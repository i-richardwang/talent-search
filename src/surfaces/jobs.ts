import "@tanstack/react-start/server-only";
import type { PgBoss, UpdateQueueOptions } from "pg-boss";
import { runTask } from "#/agents/corpus/tasks";
import { resumeParser } from "#/agents/ingestion/resume-parser";
import { reviewJudge } from "#/capabilities/corpus/review-judge";
import { collectFiles } from "#/capabilities/pool/resume-files";
import { processNextResume } from "#/capabilities/pool/talent-import";
import {
	ensureTaskQueue,
	type JobKind,
	jobKey,
	jobPayload,
	startQueue,
} from "#/platform/jobs/queue";
import { moduleEnabled } from "#/platform/runtime/deployment";

/** 外部判定模式下 review 仍需按排班运行以生效外部提交并收集新词。 */
const SCHEDULE: Record<JobKind, string> = {
	derive: "*/5 * * * *",
	review: "0 3 * * *",
};

/**
 * 一轮最多读 8 份简历，逐份调离线视觉模型，给足一小时；进程崩溃靠心跳释放 exclusive 队列。
 * 不重试：没处理完的简历仍是待处理状态，下一分钟的排班接着读。
 */
const RESUME_QUEUE = {
	retryLimit: 0,
	expireInSeconds: 60 * 60,
	heartbeatSeconds: 60,
} satisfies UpdateQueueOptions;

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
		await ensureTaskQueue(boss, kind);
		await boss.schedule(
			kind,
			SCHEDULE[kind],
			{ trigger: "schedule" },
			{ tz, singletonKey: jobKey({ trigger: "schedule" }) },
		);
		await boss.work(kind, async (jobs) => {
			if (kind === "review" && reviewJudge() === "off") return;
			for (const job of jobs) {
				const origin = jobPayload.parse(job.data);
				// 管理员发起的和外部交回结果后的运行不能落空：同类任务正在跑就等它结束。
				await runTask(kind, {
					...origin,
					wait: origin.trigger === "admin" || origin.trigger === "result",
				});
			}
		});
	}
	if (!moduleEnabled("pool")) {
		// 排班存在库里：从工作台改成不含外部人才库的形态后，要删掉旧排班才不会每分钟空投任务。
		await boss.unschedule("resume-import");
		return;
	}
	await boss.createQueue("resume-import", { policy: "exclusive" });
	await boss.updateQueue("resume-import", RESUME_QUEUE);
	await boss.schedule("resume-import", "* * * * *");
	await boss.work("resume-import", async () => {
		let published = false;
		for (let i = 0; i < 8; i++) {
			const outcome = await processNextResume(resumeParser);
			if (outcome === "idle" || outcome === "stopped") break;
			if (outcome === "published") published = true;
		}
		if (published)
			await boss.send(
				"derive",
				{ trigger: "import" },
				{ singletonKey: jobKey({ trigger: "import" }) },
			);
		await collectFiles();
	});
}

export function startJobs(): Promise<void> {
	return startQueue(setup);
}
