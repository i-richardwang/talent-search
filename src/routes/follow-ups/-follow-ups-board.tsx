import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { CalendarClockIcon, SearchXIcon, UsersIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
	FOLLOW_FILTER_OPTIONS,
	FOLLOW_SORT_OPTIONS,
	FollowUpProgress,
	INTENT_FILTER_OPTIONS,
	memberStageColor,
	QuickStatusPopover,
	SelectFilter,
} from "#/components/candidate-status";
import { TouchForm } from "#/components/person-touches";
import { Button } from "#/components/ui/button";
import { Empty } from "#/components/ui/empty";
import { Modal, ModalBody } from "#/components/ui/modal";
import { SearchBar } from "#/components/ui/search-bar";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { Tabs } from "#/components/ui/tabs";
import { Tag } from "#/components/ui/tag";
import { TextLink } from "#/components/ui/text-link";
import type { Touch } from "#/ingestion/touch";
import { dots, localDate } from "#/lib/format";
import {
	AdminPage,
	ListSurface,
	useSearchDraft,
} from "#/routes/-components/admin-page";
import { TablePageLink, TablePager } from "#/routes/-components/table-pager";
import type { followUps } from "#/server/follow-ups";
import { type FollowUpSearch, followUpSearch } from "./-search";

type Board = Awaited<ReturnType<typeof followUps>>;

/** 「我的跟进」的写动作，由路由接线；设计系统传样例桩。 */
export type FollowUpActions = {
	draftTouch: (person: string, text: string, today: string) => Promise<Touch>;
	recordTouch: (person: string, touch: Touch) => Promise<void>;
	refresh: () => Promise<void> | void;
};

/**
 * 本人的跟进队列：「待我跟进」是今天到期和逾期的人，「我负责的」是本人负责的全部外部候选人。
 * 每行带着此人所在的进行中寻访清单和本清单阶段，点开行在右侧看档案。
 */
export function FollowUpsBoard({
	board,
	search,
	actions,
	pending = false,
	today,
	children,
}: {
	board: Board;
	search: FollowUpSearch;
	actions: FollowUpActions;
	pending?: boolean;
	today?: string;
	children?: ReactNode;
}) {
	const navigate = useNavigate();
	const router = useRouter();
	const currentDay = today ?? localDate(new Date());
	const view = search.view ?? "due";
	const [needle, setNeedle] = useSearchDraft(search.q ?? "", view);
	const [contact, setContact] = useState<{
		person: string;
		name: string;
	} | null>(null);
	const { table, counts } = board;
	const filtered = Boolean(search.q || search.intent || search.follow);

	function go(next: FollowUpSearch) {
		void navigate({ search: followUpSearch(next), to: "/follow-ups" });
	}
	function filter(patch: Partial<FollowUpSearch>) {
		go({ ...search, ...patch, page: undefined });
	}

	return (
		<AdminPage title="我的跟进">
			<Tabs
				activeKey={view}
				items={[
					{ key: "due", label: `待我跟进 ${counts.due}` },
					{ key: "owned", label: `我负责的 ${counts.owned}` },
				]}
				onChange={(key) =>
					go({
						intent: search.intent,
						sort: search.sort,
						view: key === "owned" ? "owned" : undefined,
					})
				}
			/>
			<div className="flex flex-wrap items-center gap-2">
				<SelectFilter
					label="求职意向"
					value={search.intent ?? ""}
					options={INTENT_FILTER_OPTIONS}
					change={(v) => filter({ intent: v || undefined })}
				/>
				{view === "owned" && (
					<SelectFilter
						label="跟进日期"
						value={search.follow ?? ""}
						options={FOLLOW_FILTER_OPTIONS}
						change={(v) => filter({ follow: v || undefined })}
					/>
				)}
				<div className="ms-auto flex items-center gap-1.5">
					<SearchBar
						aria-label="搜索姓名、公司、岗位或备注"
						expandable
						loading={pending}
						onChange={setNeedle}
						onSearch={(term) => filter({ q: term || undefined })}
						placeholder="姓名、公司、岗位或备注"
						value={needle}
					/>
					<SelectFilter
						label="排序"
						value={search.sort ?? "follow"}
						options={FOLLOW_SORT_OPTIONS}
						change={(v) => filter({ sort: v === "follow" ? undefined : v })}
					/>
				</div>
			</div>
			<ListSurface busy={pending}>
				{table.total === 0 ? (
					filtered ? (
						<Empty
							action={
								<Button
									disabled={pending}
									onClick={() => go({ sort: search.sort, view: search.view })}
								>
									清除筛选
								</Button>
							}
							icon={SearchXIcon}
							size="large"
							title="没有匹配的候选人"
						/>
					) : view === "due" ? (
						<Empty
							action={
								counts.owned > 0 && (
									<Button
										disabled={pending}
										onClick={() => go({ view: "owned" })}
									>
										查看我负责的
									</Button>
								)
							}
							description="约定的下次跟进日到了，候选人会出现在这里。"
							icon={CalendarClockIcon}
							size="large"
							title="今天没有到期的跟进"
						/>
					) : (
						<Empty
							action={
								<Button
									render={
										<Link
											search={{
												page: undefined,
												poolId: undefined,
												q: "",
												tab: undefined,
											}}
											to="/pools"
										/>
									}
								>
									前往外部人才池
								</Button>
							}
							description="登记联系或在外部人才池认领候选人后，会出现在这里。"
							icon={UsersIcon}
							size="large"
							title="你还没有负责的候选人"
						/>
					)
				) : (
					<Table
						aria-label={view === "due" ? "待我跟进" : "我负责的候选人"}
						footer={
							table.pages > 1 && (
								<TablePager
									linkTo={(page, state) => (
										<TablePageLink
											{...state}
											search={followUpSearch({ ...search, page })}
											to="/follow-ups"
										/>
									)}
									pending={pending}
									table={table}
									units={{ row: "位", total: "人" }}
								/>
							)
						}
						inert={pending}
						narrow="cards"
					>
						<TableHeader>
							<TableRow>
								<TableHead>候选人</TableHead>
								<TableHead>求职意向</TableHead>
								<TableHead>跟进进度</TableHead>
								<TableHead>进行中的寻访清单</TableHead>
								<TableHead>最新备注</TableHead>
								<TableHead />
							</TableRow>
						</TableHeader>
						<TableBody>
							{table.rows.map((row) => {
								const detail = {
									params: { personId: row.personId },
									resetScroll: false,
									search,
									to: "/follow-ups/$personId",
								} as const;
								const role = dots(row.company, row.title);
								return (
									<TableRow
										key={row.personId}
										onActivate={() => void router.navigate(detail)}
									>
										<TableCell cellSlot="title" className="min-w-40 max-w-56">
											<div className="flex flex-col gap-0.5">
												<TextLink
													render={<Link {...detail} preload={false} />}
													tabIndex={-1}
												>
													{row.name}
												</TextLink>
												{role && (
													<span className="truncate text-fg-secondary text-xs">
														{role}
													</span>
												)}
											</div>
										</TableCell>
										<TableCell
											cellLabel="求职意向"
											className="whitespace-nowrap"
										>
											<QuickStatusPopover
												canOperate
												intent={row.touchIntent}
												nextFollowUpAt={row.nextFollowUpAt}
												onOpenFullTouch={() =>
													setContact({ person: row.personId, name: row.name })
												}
												onSaved={actions.refresh}
												personId={row.personId}
												saveTouch={actions.recordTouch}
												today={currentDay}
											/>
										</TableCell>
										<TableCell
											cellLabel="跟进进度"
											className="whitespace-nowrap"
										>
											<FollowUpProgress
												lastTouchedAt={row.lastTouchedAt}
												nextFollowUpAt={row.nextFollowUpAt}
												today={currentDay}
											/>
										</TableCell>
										<TableCell cellLabel="进行中的寻访清单">
											{row.lists.length ? (
												<div className="flex max-w-64 flex-wrap gap-1">
													{row.lists.map((list) => (
														<Link
															className="focus-ring max-w-full rounded-xs"
															key={list.id}
															onClick={(e) => e.stopPropagation()}
															params={{ listId: list.id }}
															title={`${list.name} · 本清单阶段：${list.stage}`}
															to="/lists/$listId"
														>
															<Tag
																className="max-w-full"
																color={memberStageColor(list.stage)}
																size="small"
															>
																<span className="truncate">{list.name}</span>
																<span>· {list.stage}</span>
															</Tag>
														</Link>
													))}
												</div>
											) : (
												<span className="text-fg-tertiary">—</span>
											)}
										</TableCell>
										<TableCell
											cellLabel="最新备注"
											className="text-fg-secondary"
											title={row.latestNotes || undefined}
										>
											<span className="block max-w-28 truncate 2xl:max-w-64">
												{row.latestNotes || "—"}
											</span>
										</TableCell>
										<TableCell
											cellLabel="操作"
											cellSlot="extra"
											className="whitespace-nowrap text-end"
										>
											<Button
												className="text-fg-secondary hover:text-fg"
												onClick={(e) => {
													e.stopPropagation();
													setContact({ person: row.personId, name: row.name });
												}}
												size="small"
												type="text"
											>
												登记联系
											</Button>
										</TableCell>
									</TableRow>
								);
							})}
						</TableBody>
					</Table>
				)}
			</ListSurface>
			{contact && (
				<Modal
					open
					onCancel={() => setContact(null)}
					title={`登记联系 · ${contact.name}`}
				>
					<ModalBody>
						<TouchForm
							draft={(text, day) =>
								actions.draftTouch(contact.person, text, day)
							}
							onCancel={() => setContact(null)}
							save={async (touch) => {
								await actions.recordTouch(contact.person, touch);
								setContact(null);
								await actions.refresh();
							}}
						/>
					</ModalBody>
				</Modal>
			)}
			{children}
		</AdminPage>
	);
}
