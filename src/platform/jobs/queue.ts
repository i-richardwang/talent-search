import "@tanstack/react-start/server-only";
import { sql, TransactionRollbackError } from "drizzle-orm";
import { fromDrizzle, PgBoss } from "pg-boss";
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
