import "@tanstack/react-start/server-only";
import { deriveMode } from "#/capabilities/corpus/derive-standard";
import { reviewJudge } from "#/capabilities/corpus/review-judge";
import type { Abilities } from "#/kernel/auth";
import type { Assembly } from "#/kernel/modules";
import {
	type DeploymentConfig,
	deploymentSummary,
	editionLabel,
	MODULE_IDS,
	MODULE_MANIFEST,
} from "#/kernel/modules";
import { borrowedTier, profileConfigured } from "#/platform/ai/router";
import { deployment, moduleEnabled } from "#/platform/runtime/deployment";

export const currentDeployment = (): DeploymentConfig => deployment();

/** 页面上两处 AI 入口是否显示：联系纪要整理与 AI 助手共用一个端点，都要助手模块启用且端点已配置。 */
export function assistantsFor(abilities: Abilities) {
	const ready = moduleEnabled("copilot") && profileConfigured("copilot");
	return {
		touchAssist: abilities["pool:operate"] && ready,
		copilot: abilities["copilot:use"] && ready,
	};
}

export function searchAssists() {
	return {
		understanding: profileConfigured("understanding"),
		assessAvailable: profileConfigured("assess"),
	};
}

const opened = (label: string, ready: boolean, off: string) => ({
	label,
	status: ready ? "已开通" : off,
	ready,
});

const BORROWED: Record<string, string> = { LLM: "AI 搜索" };

/** AI 助手未单独配置端点时借用低档端点：能用，但生产环境应指向独立的合规端点。 */
function copilotCapability(): Assembly["capabilities"][number] {
	if (!profileConfigured("copilot"))
		return opened("AI 助手", false, "未开通，页面上不显示入口");
	const borrowed = borrowedTier();
	return {
		label: "AI 助手",
		status: borrowed
			? `已开通，借用${BORROWED[borrowed] ?? borrowed}的模型端点`
			: "已开通",
		ready: true,
	};
}

const DERIVE: Record<
	ReturnType<typeof deriveMode>,
	Assembly["capabilities"][number]
> = {
	model: {
		label: "经历解析",
		status: "AI 抽取能力并对齐岗位序列",
		ready: true,
	},
	external: { label: "经历解析", status: "由外部服务解析", ready: true },
	text: { label: "经历解析", status: "未开通 AI，只建经历索引", ready: false },
};

const REVIEW: Record<
	ReturnType<typeof reviewJudge>,
	Assembly["capabilities"][number]
> = {
	model: { label: "技能词典整理", status: "AI 整理", ready: true },
	external: { label: "技能词典整理", status: "由外部服务整理", ready: true },
	off: { label: "技能词典整理", status: "已关闭", ready: false },
};

export function deploymentAssembly(): Assembly {
	const { edition, modules, instanceName } = deployment();
	const judge = reviewJudge();
	return {
		edition,
		editionLabel: editionLabel(edition),
		instanceName,
		modules: MODULE_IDS.map((id) => ({
			id,
			label: MODULE_MANIFEST[id].label,
			enabled: modules[id],
		})),
		queues: [
			"经历解析",
			...(judge === "off" ? [] : ["技能词典整理"]),
			...(modules.pool ? ["简历导入"] : []),
		],
		capabilities: [
			opened(
				"AI 搜索",
				profileConfigured("understanding"),
				"未开通，只能用关键词搜索",
			),
			DERIVE[deriveMode()],
			REVIEW[judge],
			...(modules.pool
				? [opened("简历解析", profileConfigured("resume"), "未开通")]
				: []),
			...(modules.copilot ? [copilotCapability()] : []),
		],
	};
}

/** 服务启动时校验装配并打印形态、队列与能力摘要；配置非法直接抛错中止进程。 */
export function bootDeployment(): DeploymentConfig {
	const config = deployment();
	const assembly = deploymentAssembly();
	const lines = [
		...deploymentSummary(config),
		["后台任务", assembly.queues.join("、")],
		...assembly.capabilities.map(
			(capability) => [capability.label, capability.status] as const,
		),
	];
	console.info(
		`人才搜索部署装配\n${lines.map(([label, value]) => `${label}：${value}`).join("\n")}`,
	);
	return config;
}
