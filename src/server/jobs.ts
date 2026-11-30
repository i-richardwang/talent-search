/**
 * pg-boss 在应用进程中调度解析与整理，队列和时刻存于 pgboss schema。
 * exclusive 队列各只保留一个待处理或运行任务。处理函数检查任务是否需要运行，
 * 记录、锁、日志与执行交给 tasks.ts。
 */

import "@tanstack/react-start/server-only";
import { sql, TransactionRollbackError } from "drizzle-orm";
import { fromDrizzle, PgBoss, type UpdateQueueOptions } from "pg-boss";
import { z } from "zod";
import { db } from "#/db";
import { auditEvent } from "#/db/schema";
import {
	AUTOMATIC_TRIGGERS,
	type Rejudge,
	rejudgeOf,
	type TaskKind,
} from "#/lib/task";
import { collectFiles } from "./resume-files";
import { reviewJudge } from "./review";
import { processNextResume } from "./talent-import";
import { ensureDefaultPool } from "./talent-pools";
import { runTask } from "./tasks";

/** 后台跑的两种任务。同步不在其中：它读的是别处的数据，由命令行按外面的节奏跑。 */
export type JobKind = Exclude<TaskKind, "sync">;

/**
 * 自动解析开启时，每五分钟检查待解析的段和待发布的暂存结果。整理一天一次，
 * 只判还没判过的词（`corpus/vocabulary.ts`）。判定归外部时这一轮
 * 仍然会跑——它要让外部提交的判定生效，并且收集新的词。
 */
const SCHEDULE: Record<JobKind, string> = {
	derive: "*/5 * * * *",
	review: "0 3 * * *",
};

/**
 * 两个队列共用的设置，每次启动写一遍，库里的队列总是这里的样子。失败不重试：下一次
 * 排班自然再来。
 *
 * pg-boss 把跑过 `expireInSeconds` 的任务判失败，而一轮解析可能跑好几个小时，所以时限
 * 放到它允许的最长一天；进程死掉由心跳在一两分钟内发现，exclusive 队列不会因为一个
 * 没人在跑的任务停一整天。
 */
const QUEUE = {
	retryLimit: 0,
	expireInSeconds: 24 * 60 * 60,
	heartbeatSeconds: 60,
} satisfies UpdateQueueOptions;

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL 未配置");

/*
 * 进程里只有一个 boss。开发服务器改一个文件就重新求值一遍这个模块，而上一个
 * boss 还在轮询——存在 globalThis 上，重新求值拿到的是同一个。
 */
const HANDLE = Symbol.for("talent-search.jobs");
type Handle = { boss: PgBoss; ready: Promise<void> };
const registry = globalThis as { [HANDLE]?: Handle };

async function setup(boss: PgBoss): Promise<void> {
	reviewJudge();
	boss.on("error", (error) => console.error("pg-boss：", error));
	boss.on("warning", ({ message, data }) =>
		console.warn("pg-boss：", message, data),
	);
	// 进程可能比库先起来：先等一会儿库，约两分半钟后仍不通才放弃
	await boss.start({ attempts: 10 });
	const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
	for (const kind of Object.keys(SCHEDULE) as JobKind[]) {
		// 策略只能在建队列时定；已有的队列 `createQueue` 不动它，其余设置由 `updateQueue` 写
		await boss.createQueue(kind, { policy: "exclusive" });
		await boss.updateQueue(kind, QUEUE);
		await boss.schedule(kind, SCHEDULE[kind], { trigger: "schedule" }, { tz });
		await boss.work(kind, async (jobs) => {
			if (kind === "review" && reviewJudge() === "off") return;
			for (const job of jobs) await runTask(kind, jobPayload.parse(job.data));
		});
	}
	await ensureDefaultPool();
	await boss.createQueue("resume-import", { policy: "exclusive" });
	await boss.schedule("resume-import", "* * * * *");
	await boss.work("resume-import", async () => {
		let published = false;
		for (let i = 0; i < 8; i++) {
			const outcome = await processNextResume();
			if (outcome === "idle") break;
			if (outcome === "published") published = true;
		}
		if (published) await boss.send("derive", { trigger: "import" });
		await collectFiles();
	});
}

/** 启动排班；服务端入口（`src/server.ts`）调一次。 */
export function startJobs(): Promise<void> {
	if (!registry[HANDLE]) {
		const boss = new PgBoss({ connectionString: url });
		registry[HANDLE] = { boss, ready: setup(boss) };
	}
	return registry[HANDLE].ready;
}

const jobPayload = z.discriminatedUnion("trigger", [
	z.object({ trigger: z.enum(AUTOMATIC_TRIGGERS) }),
	z.object({
		trigger: z.literal("admin"),
		requestEventId: z.int32().positive(),
		rejudge: z.unknown().transform(rejudgeOf).optional(),
	}),
]);

type JobRequest = { kind: "derive" } | { kind: "review"; rejudge?: Rejudge };

async function readyBoss() {
	const handle = registry[HANDLE];
	if (!handle) throw new Error("后台任务没有启动：这条路只在应用进程里通");
	await handle.ready;
	return handle.boss;
}

/** 请求与任务一起提交。exclusive 队列拒绝重复请求时，审计事件一并回滚。 */
export async function enqueueManualTask(
	boss: Pick<PgBoss, "send">,
	userId: string,
	{ kind, ...options }: JobRequest,
) {
	try {
		return await db.transaction(async (tx) => {
			const [event] = await tx
				.insert(auditEvent)
				.values({
					userId,
					action: `request-${kind}`,
				})
				.returning({ id: auditEvent.id });
			if (!event) throw new Error("未记录任务请求");
			const job = await boss.send(
				kind,
				{
					trigger: "admin",
					requestEventId: event.id,
					...options,
				} satisfies z.input<typeof jobPayload>,
				{ db: fromDrizzle(tx, sql) },
			);
			if (!job) tx.rollback();
			return true;
		});
	} catch (error) {
		if (error instanceof TransactionRollbackError) return false;
		throw error;
	}
}
export async function requestManualJob(userId: string, request: JobRequest) {
	return enqueueManualTask(await readyBoss(), userId, request);
}

/** 外部结果已提交，请后台检查是否可以让结果生效。 */
export async function scheduleAfterResults(kind: JobKind) {
	const boss = await readyBoss();
	return boss.send(kind, { trigger: "result" });
}

export async function wakeIngestionJob(kind: "resume-import" | "derive") {
	const handle = registry[HANDLE];
	if (handle) {
		try {
			await handle.ready;
			await handle.boss.send(
				kind,
				kind === "derive" ? { trigger: "import" } : {},
			);
		} catch {
			console.warn("后台任务等待下一轮调度", kind);
		}
	}
}
