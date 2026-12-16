import "@tanstack/react-start/server-only";
import { sql, TransactionRollbackError } from "drizzle-orm";
import { fromDrizzle, PgBoss, type UpdateQueueOptions } from "pg-boss";
import { z } from "zod";
import { db } from "#/db";
import { auditEvent } from "#/db/schema";
import { moduleEnabled } from "#/lib/deployment.server";
import {
	AUTOMATIC_TRIGGERS,
	type Rejudge,
	rejudgeOf,
	type TaskKind,
} from "#/lib/task";
import { collectFiles } from "./resume-files";
import { reviewJudge } from "./review-judge";
import { processNextResume } from "./talent-import";
import { runTask } from "./tasks";

export type JobKind = Exclude<TaskKind, "sync">;

/** 外部判定模式下 review 仍需按排班运行以生效外部提交并收集新词。 */
const SCHEDULE: Record<JobKind, string> = {
	derive: "*/5 * * * *",
	review: "0 3 * * *",
};

/** 失败等待下次排班不重试；解析耗时可达数小时故设 pg-boss 上限 24h，进程崩溃靠 60s 心跳释放 exclusive 队列。 */
const QUEUE = {
	retryLimit: 0,
	expireInSeconds: 24 * 60 * 60,
	heartbeatSeconds: 60,
} satisfies UpdateQueueOptions;

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL 未配置");

// 挂载到 globalThis，避免开发服务器模块热重载重复启动 PgBoss 轮询实例
const HANDLE = Symbol.for("talent-search.jobs");
type Handle = { boss: PgBoss; ready: Promise<void> };
const registry = globalThis as { [HANDLE]?: Handle };

async function setup(boss: PgBoss): Promise<void> {
	reviewJudge();
	boss.on("error", (error) => console.error("pg-boss：", error));
	boss.on("warning", ({ message, data }) =>
		console.warn("pg-boss：", message, data),
	);
	// 容忍应用早于数据库就绪，重试约两分半钟后放弃
	await boss.start({ attempts: 10 });
	const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
	for (const kind of Object.keys(SCHEDULE) as JobKind[]) {
		// pg-boss 仅在 createQueue 时确定队列策略（已存在则忽略），其余参数需通过 updateQueue 更新
		await boss.createQueue(kind, { policy: "exclusive" });
		await boss.updateQueue(kind, QUEUE);
		await boss.schedule(kind, SCHEDULE[kind], { trigger: "schedule" }, { tz });
		await boss.work(kind, async (jobs) => {
			if (kind === "review" && reviewJudge() === "off") return;
			for (const job of jobs) await runTask(kind, jobPayload.parse(job.data));
		});
	}
	if (!moduleEnabled("pool")) {
		// 排班存在库里：从工作台改成不含外部人才库的形态后，要删掉旧排班才不会每分钟空投任务。
		await boss.unschedule("resume-import");
		return;
	}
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

export async function scheduleAfterResults(kind: JobKind) {
	const boss = await readyBoss();
	return boss.send(kind, { trigger: "result" });
}

export async function wakeIngestionJob(kind: "resume-import" | "derive") {
	if (kind === "resume-import" && !moduleEnabled("pool")) return;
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
