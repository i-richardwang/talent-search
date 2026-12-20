import {
	useLoaderData,
	useLocation,
	useNavigate,
} from "@tanstack/react-router";
import {
	ActivityIcon,
	BookUserIcon,
	CalendarClockIcon,
	ListIcon,
	ShieldCheckIcon,
	SparklesIcon,
	SquarePenIcon,
	TableIcon,
	TagsIcon,
	UserCogIcon,
	UserRoundIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { useDeployment } from "#/components/deployment-context";
import {
	type CommandGroup,
	type CommandItem,
	CommandMenu,
} from "#/components/ui/command-menu";
import { matchesHotkey } from "#/components/ui/hotkey";
import { toast } from "#/components/ui/toast";
import { useViewerPermissions } from "#/components/viewer-permissions";
import { useWorkspaceContext } from "#/components/workspace-context";
import { roleLine } from "#/kernel/person-status";
import { candidateSearch } from "#/routes/-lib/candidate-search";
import { quickLookup } from "#/surfaces/rpc/people-functions";
import { COMMIT_FAILED, useCommit } from "../-lib/commit";
import { standalone } from "../-lib/recent";
import { SEARCH_MODE_ICON } from "./mode-select";

type LookupResult = Awaited<ReturnType<typeof quickLookup>>;
type NavCommandItem = CommandItem & { keywords: string };

export function GlobalCommandMenu({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const { user, understanding } = useLoaderData({ from: "__root__" });
	const { copilot } = useViewerPermissions();
	const { modules } = useDeployment();
	const navigate = useNavigate();
	const { pathname } = useLocation();
	const homeRoute = pathname === "/";
	const { commit } = useCommit();
	const workspace = useWorkspaceContext();
	const [query, setQuery] = useState("");
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [attempt, setAttempt] = useState(0);
	const [data, setData] = useState<LookupResult | null>(null);

	function handleOpenChange(next: boolean) {
		if (!next) {
			setQuery("");
			setError(null);
		}
		onOpenChange(next);
	}

	const onToggleShortcut = useEffectEvent((event: KeyboardEvent) => {
		if (!matchesHotkey(event, "mod+k")) return;
		event.preventDefault();
		handleOpenChange(!open);
	});

	useEffect(() => {
		window.addEventListener("keydown", onToggleShortcut);
		return () => window.removeEventListener("keydown", onToggleShortcut);
	}, []);

	useEffect(() => {
		if (!open) return;
		let active = true;
		const term = query.trim();
		setLoading(true);
		setError(null);
		const timer = setTimeout(
			() => {
				void quickLookup({ data: { q: term || undefined } })
					.then((result) => {
						if (active) setData(result);
					})
					.catch(() => {
						if (active) setError("未能加载快捷检索结果，请重试");
					})
					.finally(() => {
						if (active) setLoading(false);
					});
			},
			term && attempt === 0 ? 140 : 0,
		);
		return () => {
			active = false;
			clearTimeout(timer);
		};
	}, [open, query, attempt]);

	if (!user) return null;

	async function launchSearch(text: string) {
		const ok = await commit({ kind: "sentence", text });
		if (!ok) toast.error(COMMIT_FAILED);
	}

	const trimmed = query.trim();
	const needle = trimmed.toLowerCase();
	const groups: CommandGroup[] = [];

	if (trimmed && copilot && workspace)
		groups.push({
			id: "assistant",
			title: "AI 助手",
			items: [
				{
					id: "action:assistant",
					title: `交给 AI 助手：「${trimmed}」`,
					icon: SparklesIcon,
					onSelect: () => {
						handleOpenChange(false);
						if (homeRoute) {
							workspace.requestCopilot({
								kind: "ask",
								fresh: true,
								surface: "stage",
								text: trimmed,
							});
							void navigate({ to: "/", search: { chat: "new" } });
							return;
						}
						workspace.requestCopilot({ kind: "ask", text: trimmed });
					},
				},
			],
		});
	if (trimmed && !copilot && understanding) {
		groups.push({
			id: "ask-search",
			title: "发起新搜索",
			items: [
				{
					id: "action:ask-ai",
					title: `按「${trimmed}」发起 AI 搜索`,
					icon: SEARCH_MODE_ICON.conversation,
					onSelect: () => void launchSearch(trimmed),
				},
			],
		});
	}

	if (data?.people.length) {
		groups.push({
			id: "people",
			title: modules.pool ? "候选人与员工" : "员工",
			items: data.people.map((person) => ({
				id: `person:${person.personId}`,
				title: person.name,
				description: roleLine(person) || undefined,
				icon: UserRoundIcon,
				onSelect: () =>
					void navigate({
						params: { personId: person.personId },
						to: "/p/$personId",
					}),
			})),
		});
	}

	if (data?.lists.length) {
		groups.push({
			id: "lists",
			title: "寻访清单",
			items: data.lists.map((list) => ({
				id: `list:${list.id}`,
				title: list.name,
				icon: ListIcon,
				onSelect: () =>
					void navigate({
						params: { listId: list.id },
						to: "/lists/$listId",
					}),
			})),
		});
	}

	const sessions = copilot ? (workspace?.sessions ?? []) : [];
	const matches = sessions.filter((s) =>
		s.title.toLowerCase().includes(needle),
	);
	if (matches.length)
		groups.push({
			id: "sessions",
			title: "最近对话",
			items: matches.map((s) => ({
				id: `session:${s.id}`,
				title: s.title || "新对话",
				icon: SparklesIcon,
				onSelect: () => {
					handleOpenChange(false);
					if (s.latestTurnId) {
						workspace?.openSession(s.id);
						void navigate({
							to: "/s/$turnId",
							params: { turnId: s.latestTurnId },
							search: {},
						});
						return;
					}
					workspace?.selectSession(s.id);
					void navigate({ to: "/", search: { chat: s.id } });
				},
			})),
		});
	const searches = standalone(data?.searches ?? [], sessions);
	if (searches.length) {
		groups.push({
			id: "searches",
			title: "最近搜索",
			items: searches.map((item) => ({
				id: `search:${item.turnId}`,
				title: item.title,
				icon: SEARCH_MODE_ICON[item.mode],
				onSelect: () =>
					void navigate({
						params: { turnId: item.turnId },
						to: "/s/$turnId",
					}),
			})),
		});
	}

	const navItems: NavCommandItem[] = [
		{
			id: "nav:home",
			title: copilot ? "新对话" : "新搜索",
			keywords: "home search new 新搜索 新对话 首页",
			icon: SquarePenIcon,
			onSelect: () => {
				if (copilot) workspace?.selectSession(null);
				void navigate({ to: "/", search: {} });
			},
		},
		...(copilot && workspace && !homeRoute
			? [
					{
						id: "action:copilot",
						title: "打开 AI 助手",
						keywords: "copilot assistant 整理 助手 登记 清单 跟进",
						icon: SparklesIcon,
						onSelect: () => {
							handleOpenChange(false);
							workspace.setCopilotOpen(true);
						},
					},
				]
			: []),
		...(user.abilities["pool:operate"]
			? [
					{
						id: "nav:follow-ups",
						title: "我的跟进",
						keywords: "follow due todo 跟进 待跟进 待办 我负责",
						icon: CalendarClockIcon,
						onSelect: () => void navigate({ to: "/follow-ups" }),
					},
				]
			: []),
		...(user.abilities["list:read"]
			? [
					{
						id: "nav:lists",
						title: "寻访清单",
						keywords: "lists sourcing 清单",
						icon: ListIcon,
						onSelect: () => void navigate({ to: "/lists" }),
					},
				]
			: []),
		...(user.abilities["pool:read"]
			? [
					{
						id: "nav:candidates",
						title: "外部人才库",
						keywords: "candidates external 外部 人才库 候选人 简历",
						icon: BookUserIcon,
						onSelect: () =>
							void navigate({
								search: candidateSearch({}),
								to: "/candidates",
							}),
					},
				]
			: []),
		{
			id: "nav:data",
			title: "人员总库",
			keywords: "data directory 人员 总库",
			icon: TableIcon,
			onSelect: () =>
				void navigate({ search: { page: undefined, q: "" }, to: "/data" }),
		},
		{
			id: "nav:terms",
			title: "技能词典",
			keywords: "terms skills dictionary 技能 词典 标签",
			icon: TagsIcon,
			onSelect: () =>
				void navigate({ search: { page: undefined, q: "" }, to: "/terms" }),
		},
		...(user.abilities["task:manage"]
			? [
					{
						id: "nav:tasks",
						title: "任务",
						keywords: "tasks jobs 任务",
						icon: ActivityIcon,
						onSelect: () => void navigate({ to: "/tasks" }),
					},
				]
			: []),
		...(user.abilities["audit:read"]
			? [
					{
						id: "nav:audit",
						title: "审计",
						keywords: "audit 审计",
						icon: ShieldCheckIcon,
						onSelect: () =>
							void navigate({
								search: { page: undefined, q: "" },
								to: "/audit",
							}),
					},
				]
			: []),
		...(user.abilities["account:manage"]
			? [
					{
						id: "nav:accounts",
						title: "账号",
						keywords: "accounts users 账号",
						icon: UserCogIcon,
						onSelect: () =>
							void navigate({
								search: { page: undefined, q: "" },
								to: "/accounts",
							}),
					},
				]
			: []),
	];

	const matchedNav = needle
		? navItems.filter((item) =>
				`${item.title} ${item.keywords}`.toLowerCase().includes(needle),
			)
		: navItems;

	if (matchedNav.length) {
		groups.push({
			id: "navigation",
			title: "快速导航",
			items: matchedNav,
		});
	}

	return (
		<CommandMenu
			emptyText={trimmed ? `未找到与「${trimmed}」相关的结果` : "暂无快捷项"}
			error={error}
			groups={groups}
			loading={loading}
			onOpenChange={handleOpenChange}
			onQueryChange={(next) => {
				setAttempt(0);
				setQuery(next);
			}}
			onRetry={() => setAttempt((n) => n + 1)}
			open={open}
			placeholder={`搜索姓名、公司、部门${modules.sourcing ? "、寻访清单" : ""}，或直接描述找人需求…`}
			query={query}
		/>
	);
}
