import "@tanstack/react-start/server-only";
import { sql, TransactionRollbackError } from "drizzle-orm";
import { fromDrizzle, PgBoss, type UpdateQueueOptions } from "pg-boss";
import { z } from "zod";
import {
	AUTOMATIC_TRIGGERS,
	type Rejudge,
	rejudgeOf,
	type TaskKind,
} from "#/kernel/task";
import { db } from "#/platform/db";
import { auditEvent } from "#/platform/db/schema";
import { moduleEnabled } from "#/platform/runtime/deployment";

export type JobKind = Exclude<TaskKind, "sync">;

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL 未配置");

// 挂载到 globalThis，避免开发服务器模块热重载重复启动 PgBoss 轮询实例
const HANDLE = Symbol.for("talent-search.jobs");
type Handle = { boss: PgBoss; ready: Promise<void> };
const registry = globalThis as { [HANDLE]?: Handle };

/** 进程内只启动一个队列实例；哪些任务何时运行、交给谁处理由调用方在 setup 里登记。 */
export function startQueue(
	setup: (boss: PgBoss) => Promise<void>,
): Promise<void> {
	const running = registry[HANDLE];
	if (running) return running.ready;
	const boss = new PgBoss({ connectionString: url });
	const handle: Handle = { boss, ready: setup(boss) };
	registry[HANDLE] = handle;
	// 启动失败不留下失效句柄：下一次调用重新启动，而不是永远拿到同一个失败结果。
	handle.ready.catch(() => {
		if (registry[HANDLE] === handle) delete registry[HANDLE];
		void boss.stop({ graceful: false }).catch(() => {});
	});
	return handle.ready;
}

/** 停止队列并清掉句柄；没有启动或已经停止时什么都不做。在途任务最多等 pg-boss 的宽限时间。 */
export async function stopQueue(): Promise<void> {
	const handle = registry[HANDLE];
	if (!handle) return;
	delete registry[HANDLE];
	await handle.boss.stop();
}

export const jobPayload = z.discriminatedUnion("trigger", [
	z.object({ trigger: z.enum(AUTOMATIC_TRIGGERS) }),
	z.object({
		trigger: z.literal("admin"),
		requestEventId: z.int32().positive(),
		rejudge: z.unknown().transform(rejudgeOf).optional(),
	}),
]);

/**
 * 请求按来历分类排队，各类互不挤占：排班与导入触发的算一类，外部交回结果的算一类，
 * 管理员手动发起的算一类；带重判范围的请求各不相同，每个单独排队。
 */
export function jobKey(
	origin:
		| { trigger: (typeof AUTOMATIC_TRIGGERS)[number] }
		| { trigger: "admin"; requestEventId: number; rejudge?: unknown },
): string {
	if (origin.trigger === "result") return "result";
	if (origin.trigger !== "admin") return "auto";
	return origin.rejudge ? `admin:${origin.requestEventId}` : "admin";
}

/** 失败等待下次排班不重试；解析耗时可达数小时故设 pg-boss 上限 24h，进程崩溃靠 60s 心跳让出队列里的位置。 */
const QUEUE = {
	retryLimit: 0,
	expireInSeconds: 24 * 60 * 60,
	heartbeatSeconds: 60,
} satisfies UpdateQueueOptions;

/**
 * 每一类请求（见 jobKey）同时最多一个在跑、一个在等：正在跑的时候再来的请求排在后面接着跑，
 * 不会因为队列被占着而丢掉；同一类的重复请求才合并。
 */
const POLICY = "stately";

/** 队列策略只在创建时确定；旧库里按别的策略建的队列删掉重建，排班随后重新登记。 */
export async function ensureTaskQueue(boss: PgBoss, kind: JobKind) {
	const existing = await boss.getQueue(kind);
	if (existing && existing.policy !== POLICY) await boss.deleteQueue(kind);
	await boss.createQueue(kind, { policy: POLICY });
	await boss.updateQueue(kind, QUEUE);
}

type JobRequest = { kind: "derive" } | { kind: "review"; rejudge?: Rejudge };

async function readyBoss() {
	const handle = registry[HANDLE];
	if (!handle) throw new Error("后台任务没有启动：这条路只在应用进程里通");
	await handle.ready;
	return handle.boss;
}

/** 请求与任务一起提交。已有同样的请求在等时不再重复入队，审计事件一并回滚。 */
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
				{
					db: fromDrizzle(tx, sql),
					singletonKey: jobKey({
						trigger: "admin",
						requestEventId: event.id,
						rejudge: "rejudge" in options ? options.rejudge : undefined,
					}),
				},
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
	return boss.send(
		kind,
		{ trigger: "result" },
		{ singletonKey: jobKey({ trigger: "result" }) },
	);
}

export async function wakeIngestionJob(kind: "resume-import" | "derive") {
	if (kind === "resume-import" && !moduleEnabled("pool")) return;
	const handle = registry[HANDLE];
	if (handle) {
		try {
			await handle.ready;
			if (kind === "derive")
				await handle.boss.send(
					kind,
					{ trigger: "import" },
					{ singletonKey: jobKey({ trigger: "import" }) },
				);
			else await handle.boss.send(kind, {});
		} catch {
			console.warn("后台任务等待下一轮调度", kind);
		}
	}
}
