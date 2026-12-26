import { AssistantMark } from "#/components/logo";
import { Block, BlockLink } from "#/components/ui/block";
import { Text } from "#/components/ui/text";
import type { Abilities } from "#/kernel/auth";
import type { CopilotPageContext } from "#/kernel/workspace-ops";

/** send 的提示点了直接发出；fill 的还缺对象或名字，先填进输入框等用户补完。 */
export type WelcomePrompt = {
	title: string;
	prompt: string;
	action: "send" | "fill";
};

function joinActions(parts: (string | false)[]) {
	const active = parts.filter((part): part is string => Boolean(part));
	if (active.length <= 1) return active[0] ? `可以${active[0]}` : "";
	return `可以${active.slice(0, -1).join("、")}，或${active.at(-1)}`;
}

function welcomeCopy(
	context: CopilotPageContext,
	abilities: Abilities,
): {
	title: string;
	description: string;
} {
	if (context.selectedPeople?.length) {
		return {
			title: `已选中 ${context.selectedPeople.length} 位人选`,
			description: joinActions([
				abilities["list:write"] && "批量加入清单",
				"对比背景",
				"继续细化筛选条件",
			]),
		};
	}
	if (context.personName) {
		return {
			title: `关于「${context.personName}」`,
			description: joinActions([
				"提炼经历亮点",
				abilities["pool:operate"] && "登记联系记录",
				abilities["list:write"] && "加入寻访清单",
			]),
		};
	}
	if (context.listName) {
		return {
			title: `正在处理「${context.listName}」`,
			description: joinActions([
				"梳理推进进度",
				abilities["list:write"] && "补充人选",
				abilities["list:write"] && "批量更新状态",
			]),
		};
	}
	if (context.turnId) {
		return {
			title: "继续推进当前搜索",
			description: joinActions([
				"补充或放宽条件",
				"对比人选",
				abilities["list:write"] && "将合适的人加入清单",
			]),
		};
	}
	if (context.page === "follow-ups") {
		return {
			title: "梳理今日跟进",
			description: joinActions([
				"按优先级整理待跟进人员",
				abilities["pool:operate"] && "快速登记联系进展",
			]),
		};
	}
	if (context.page === "candidates") {
		return {
			title: "外部人才库助手",
			description: "可以按经历找人、查看资料，或整理待确认的操作",
		};
	}
	return {
		title: "有什么可以帮你？",
		description: "可以找人、查看资料，或整理待确认的操作",
	};
}

function welcomePrompts(
	context: CopilotPageContext,
	abilities: Abilities,
): WelcomePrompt[] {
	const list: WelcomePrompt[] = [];
	const push = (item: WelcomePrompt) => {
		if (list.length < 3 && !list.some((it) => it.title === item.title))
			list.push(item);
	};

	if (context.selectedPeople?.length) {
		if (abilities["list:write"]) {
			push({
				title: "加入寻访清单",
				prompt: "把已选的人加入一份新清单，命名为：",
				action: "fill",
			});
		}
		push({
			title: "对比已选人选",
			prompt: "帮我对比一下已选这几位人选的核心经历亮点和差异",
			action: "send",
		});
	}

	if (context.personName) {
		push({
			title: "提炼经历亮点",
			prompt: `总结一下${context.personName}的核心经历亮点和关注点`,
			action: "send",
		});
		if (abilities["pool:operate"]) {
			push({
				title: "登记联系进展",
				prompt: `帮我给${context.personName}登记一次今天的联系记录：`,
				action: "fill",
			});
		}
		if (abilities["list:write"]) {
			push({
				title: "加入寻访清单",
				prompt: `把${context.personName}加入寻访清单：`,
				action: "fill",
			});
		}
	}

	if (context.listName) {
		push({
			title: "梳理清单推进情况",
			prompt: `帮我看看「${context.listName}」里目前各阶段的人员分布和待跟进情况`,
			action: "send",
		});
		if (abilities["pool:operate"]) {
			push({
				title: "批量补充跟进",
				prompt: `帮我登记「${context.listName}」中候选人的最新联系进展：`,
				action: "fill",
			});
		}
	}

	if (context.page === "follow-ups" && abilities["pool:operate"]) {
		push({
			title: "整理今日待跟进",
			prompt: "帮我按优先级整理今天需要跟进的人",
			action: "send",
		});
		push({
			title: "登记联系记录",
			prompt: "帮我登记一次今天的联系记录：",
			action: "fill",
		});
	}

	if (context.turnId) {
		push({
			title: "补充或放宽条件",
			prompt: "在当前搜索结果的基础上，再放宽或补充条件：",
			action: "fill",
		});
		push({
			title: "概括本批人选特点",
			prompt: "帮我总结一下当前搜索结果里靠前几位候选人的共同特点",
			action: "send",
		});
	}

	push({
		title: "按经历找人",
		prompt: "找做过推荐算法、带过团队的人",
		action: "fill",
	});
	if (abilities["list:read"]) {
		push({
			title: "查看进行中的清单",
			prompt: "我有哪些进行中的寻访清单？",
			action: "send",
		});
	}
	if (abilities["pool:operate"]) {
		push({
			title: "整理今日待跟进",
			prompt: "帮我整理今天要跟进的人",
			action: "send",
		});
	}

	return list;
}

export function CopilotWelcome({
	context,
	abilities,
	onPick,
}: {
	context: CopilotPageContext;
	abilities: Abilities;
	onPick: (item: WelcomePrompt) => void;
}) {
	const { title, description } = welcomeCopy(context, abilities);
	const prompts = welcomePrompts(context, abilities);
	return (
		<div className="mt-auto flex w-full flex-col gap-5 pt-8 pb-3">
			<div className="flex flex-col items-start gap-2.5">
				<AssistantMark size="lg" />
				<div className="flex flex-col gap-1">
					<h2 className="font-semibold text-fg text-xl tracking-tight">
						{title}
					</h2>
					<Text size="sm" type="secondary">
						{description}
					</Text>
				</div>
			</div>
			<div className="flex flex-col gap-2">
				{prompts.map((item) => (
					<Block
						clickable
						gap={2}
						key={item.title}
						paddingBlock={10}
						paddingInline={14}
						variant="outlined"
					>
						<BlockLink
							className="font-medium text-fg text-sm"
							render={<button type="button" onClick={() => onPick(item)} />}
						>
							{item.title}
						</BlockLink>
						<Text className="line-clamp-2" size="xs" type="tertiary">
							{item.prompt}
						</Text>
					</Block>
				))}
			</div>
		</div>
	);
}
