import { useLoaderData, useNavigate } from "@tanstack/react-router";
import {
	ActivityIcon,
	CalendarClockIcon,
	FolderOpenIcon,
	ListIcon,
	MessageSquareTextIcon,
	SearchIcon,
	ShieldCheckIcon,
	SquarePenIcon,
	TableIcon,
	TagsIcon,
	UserCogIcon,
	UserRoundIcon,
} from "lucide-react";
import {
	useCallback,
	useEffect,
	useEffectEvent,
	useMemo,
	useState,
} from "react";
import {
	type CommandGroup,
	type CommandItem,
	CommandMenu,
} from "#/components/ui/command-menu";
import { matchesHotkey } from "#/components/ui/hotkey";
import { toast } from "#/components/ui/toast";
import { dots } from "#/lib/format";
import { poolSearch } from "#/routes/pools/-search";
import { quickLookup } from "#/server/functions";
import { COMMIT_FAILED, useCommit } from "../-lib/commit";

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
	const navigate = useNavigate();
	const { commit } = useCommit();
	const [query, setQuery] = useState("");
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [attempt, setAttempt] = useState(0);
	const [data, setData] = useState<LookupResult | null>(null);

	const handleOpenChange = useCallback(
		(next: boolean) => {
			if (!next) {
				setQuery("");
				setError(null);
			}
			onOpenChange(next);
		},
		[onOpenChange],
	);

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

	const launchSearch = useCallback(
		async (text: string) => {
			const ok = await commit({ kind: "sentence", text });
			if (!ok) toast.error(COMMIT_FAILED);
		},
		[commit],
	);

	const groups = useMemo<CommandGroup[]>(() => {
		const trimmed = query.trim();
		const needle = trimmed.toLowerCase();
		const result: CommandGroup[] = [];

		if (trimmed && understanding) {
			result.push({
				id: "ask-search",
				title: "发起新搜索",
				items: [
					{
						id: "action:ask-ai",
						title: `按「${trimmed}」发起 AI 搜索`,
						description: "交由 AI 理解需求并直接生成候选名单",
						icon: MessageSquareTextIcon,
						onSelect: () => void launchSearch(trimmed),
					},
				],
			});
		}

		if (data?.people.length) {
			result.push({
				id: "people",
				title: "候选人与员工",
				items: data.people.map((person) => ({
					id: `person:${person.personId}`,
					title: person.name,
					description: dots(person.company, person.title) || person.talentType,
					extra: person.talentType,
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
			result.push({
				id: "lists",
				title: "寻访清单",
				items: data.lists.map((list) => ({
					id: `list:${list.id}`,
					title: list.name,
					extra: `${list.members} 人`,
					icon: ListIcon,
					onSelect: () =>
						void navigate({
							params: { listId: list.id },
							to: "/lists/$listId",
						}),
				})),
			});
		}

		if (user?.poolAccess !== "none" && data?.pools.length) {
			result.push({
				id: "pools",
				title: "外部人才池",
				items: data.pools.map((pool) => ({
					id: `pool:${pool.id}`,
					title: pool.name,
					extra: `${pool.members} 人`,
					icon: FolderOpenIcon,
					onSelect: () =>
						void navigate({
							search: poolSearch({ poolId: pool.id }),
							to: "/pools",
						}),
				})),
			});
		}

		if (data?.searches.length) {
			result.push({
				id: "searches",
				title: "最近搜索",
				items: data.searches.map((item) => ({
					id: `search:${item.turnId}`,
					title: item.title,
					icon:
						item.mode === "conversation" ? MessageSquareTextIcon : SearchIcon,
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
				title: "发起新搜索",
				keywords: "home search new 新搜索 首页",
				icon: SquarePenIcon,
				onSelect: () => void navigate({ to: "/" }),
			},
			{
				id: "nav:lists",
				title: "寻访清单",
				keywords: "lists sourcing 清单",
				icon: ListIcon,
				onSelect: () => void navigate({ to: "/lists" }),
			},
			...(user?.poolAccess !== "none"
				? [
						{
							id: "nav:pools",
							title: "外部人才池",
							keywords: "pools external 人才池 简历",
							icon: FolderOpenIcon,
							onSelect: () =>
								void navigate({
									search: poolSearch({ all: true }),
									to: "/pools",
								}),
						},
					]
				: []),
			...(user?.poolAccess === "operate"
				? [
						{
							id: "nav:due",
							title: "今日待跟进候选人",
							keywords: "follow due todo 跟进 待办",
							icon: CalendarClockIcon,
							onSelect: () =>
								void navigate({
									search: poolSearch({
										all: true,
										owner: "mine",
										follow: "due",
									}),
									to: "/pools",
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
			...(user?.admin
				? [
						{
							id: "nav:tasks",
							title: "系统任务",
							keywords: "tasks jobs 任务",
							icon: ActivityIcon,
							onSelect: () => void navigate({ to: "/tasks" }),
						},
						{
							id: "nav:audit",
							title: "审计记录",
							keywords: "audit 审计",
							icon: ShieldCheckIcon,
							onSelect: () =>
								void navigate({
									search: { page: undefined, q: "" },
									to: "/audit",
								}),
						},
						{
							id: "nav:accounts",
							title: "账号管理",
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
			result.push({
				id: "navigation",
				title: "快速导航",
				items: matchedNav,
			});
		}

		return result;
	}, [data, launchSearch, navigate, query, understanding, user]);

	if (!user) return null;

	return (
		<CommandMenu
			emptyText={
				query.trim() ? `未找到与「${query.trim()}」相关的结果` : "暂无快捷项"
			}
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
			placeholder="搜索姓名、公司、寻访清单、人才池，或直接描述找人需求…"
			query={query}
		/>
	);
}
