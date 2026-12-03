import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DataCoverage } from "#/components/data-coverage";
import { PersonLists } from "#/components/person-lists";
import { PersonOwner } from "#/components/person-owner";
import { TouchForm } from "#/components/person-touches";
import { PoolPermissions } from "#/components/pool-permissions";
import { SourcingListCard } from "#/components/sourcing-list-card";
import { pageAt, tablePage } from "#/lib/paging";
import { ListWorkspace } from "#/routes/lists/$listId/-list-workspace";
import { type PoolActions, PoolBoard } from "#/routes/pools/-pool-board";
import { poolSearch } from "#/routes/pools/-search";
import { Routed } from "../scripts/design-system/preview/routed";
import { visibleText } from "./render";

const NOOP_POOL_ACTIONS: PoolActions = {
	loadAssignees: async () => [],
	assignOwners: async (people) => ({ updated: people.length, skipped: 0 }),
	decide: async () => {},
	upload: async () => {},
	draftTouch: async (_person, text, today) => ({ touched: today, notes: text }),
	recordTouch: async () => {},
	savePool: async () => {},
	orgs: async () => [],
	refresh: () => {},
};

const SAMPLE_OVERVIEW = {
	totalPeople: 49,
	employees: 29,
	externalPeople: 20,
	byRecruitment: { 社招: 13, 校招: 2 },
	withInterviews: 4,
	withEvaluations: 3,
	missingEvaluations: 1,
	parsing: { total: 80, parsed: 60, pending: 20 },
};

describe("PersonOwner 防撞单与归属状态", () => {
	test("无人负责时展示未分配与认领跟进入口", () => {
		const html = renderToStaticMarkup(
			<Routed url="/p/P1">
				<PersonOwner
					owner={{
						id: null,
						name: "",
						activeProtection: false,
						claim: "direct",
						canTransfer: false,
						canRelease: false,
					}}
					personId="P1"
					viewerId="u-1"
				/>
			</Routed>,
		);
		const text = visibleText(html);
		assert.match(text, /未分配跟进人/);
		assert.match(text, /认领跟进/);
		assert.doesNotMatch(text, /转交|释放|避免重复触达/);
	});

	test("本人负责时展示由我跟进与转交、释放操作", () => {
		const html = renderToStaticMarkup(
			<Routed url="/p/P1">
				<PersonOwner
					owner={{
						id: "u-1",
						name: "陈思琪",
						activeProtection: true,
						claim: null,
						canTransfer: true,
						canRelease: true,
					}}
					personId="P1"
					viewerId="u-1"
				/>
			</Routed>,
		);
		const text = visibleText(html);
		assert.match(text, /由我跟进/);
		assert.match(text, /转交/);
		assert.match(text, /释放/);
		assert.doesNotMatch(text, /认领跟进|避免重复触达/);
	});

	test("他人负责时展示防撞单提示，维护者可接管，管理员显示接管与转交", () => {
		const nonAdminHtml = renderToStaticMarkup(
			<Routed url="/p/P1">
				<PersonOwner
					owner={{
						id: "u-other",
						name: "陈思琪",
						activeProtection: true,
						claim: "confirm",
						canTransfer: false,
						canRelease: false,
					}}
					personId="P1"
					viewerId="u-1"
				/>
			</Routed>,
		);
		const nonAdminText = visibleText(nonAdminHtml);
		assert.match(nonAdminText, /由 陈思琪 跟进/);
		assert.match(nonAdminText, /近期活跃，避免重复触达/);
		assert.match(nonAdminText, /接管/);
		assert.doesNotMatch(nonAdminText, /转交|释放/);

		const expiredHtml = renderToStaticMarkup(
			<Routed url="/p/P1">
				<PersonOwner
					owner={{
						id: "u-other",
						name: "陈思琪",
						activeProtection: false,
						claim: "direct",
						canTransfer: false,
						canRelease: false,
					}}
					personId="P1"
					viewerId="u-1"
				/>
			</Routed>,
		);
		const expiredText = visibleText(expiredHtml);
		assert.match(expiredText, /由 陈思琪 跟进/);
		assert.match(expiredText, /已过保护期/);
		assert.match(expiredText, /接管/);
		assert.doesNotMatch(expiredText, /避免重复触达/);

		const adminHtml = renderToStaticMarkup(
			<Routed url="/p/P1">
				<PersonOwner
					owner={{
						id: "u-other",
						name: "陈思琪",
						activeProtection: true,
						claim: "direct",
						canTransfer: true,
						canRelease: true,
					}}
					personId="P1"
					viewerId="u-admin"
				/>
			</Routed>,
		);
		const adminText = visibleText(adminHtml);
		assert.match(adminText, /由 陈思琪 跟进/);
		assert.match(adminText, /接管/);
		assert.match(adminText, /转交/);
		assert.match(adminText, /释放/);
	});

	test("登记联系表单在他人负责时给出接管选择：保护期外默认接管，保护期内须确认沟通", () => {
		const otherHtml = renderToStaticMarkup(
			<PoolPermissions
				value={{ assist: false, operate: true, viewerId: "u-1" }}
			>
				<TouchForm
					owner={{ id: "u-other", name: "陈思琪", activeProtection: true }}
					save={async () => {}}
				/>
			</PoolPermissions>,
		);
		assert.match(
			visibleText(otherHtml),
			/当前由 陈思琪 近期跟进中，请先与对方沟通，避免重复触达/,
		);
		assert.match(
			visibleText(otherHtml),
			/我已与 陈思琪 沟通，同时接管为我负责/,
		);
		assert.match(otherHtml, /role="checkbox"[^>]*aria-checked="false"/);
		assert.doesNotMatch(visibleText(otherHtml), /不会自动变更跟进人/);

		const expiredOtherHtml = renderToStaticMarkup(
			<PoolPermissions
				value={{ assist: false, operate: true, viewerId: "u-1" }}
			>
				<TouchForm
					owner={{ id: "u-other", name: "陈思琪", activeProtection: false }}
					save={async () => {}}
				/>
			</PoolPermissions>,
		);
		assert.match(
			visibleText(expiredOtherHtml),
			/当前归属 陈思琪（已过保护期）/,
		);
		assert.match(
			visibleText(expiredOtherHtml),
			/同时接管为我负责（后续待跟进提醒将归属你）/,
		);
		assert.match(expiredOtherHtml, /role="checkbox"[^>]*aria-checked="true"/);
		assert.doesNotMatch(visibleText(expiredOtherHtml), /不会自动变更跟进人/);

		const selfHtml = renderToStaticMarkup(
			<PoolPermissions
				value={{ assist: false, operate: true, viewerId: "u-1" }}
			>
				<TouchForm
					owner={{ id: "u-1", name: "我自己", activeProtection: true }}
					save={async () => {}}
				/>
			</PoolPermissions>,
		);
		assert.doesNotMatch(visibleText(selfHtml), /接管|跟进中|已过保护期/);
		assert.doesNotMatch(selfHtml, /role="checkbox"/);

		const editHtml = renderToStaticMarkup(
			<PoolPermissions
				value={{ assist: false, operate: true, viewerId: "u-1" }}
			>
				<TouchForm
					initial={{ touched: "2026-11-20", notes: "已有备注" }}
					owner={{ id: "u-other", name: "陈思琪", activeProtection: true }}
					save={async () => {}}
				/>
			</PoolPermissions>,
		);
		assert.doesNotMatch(visibleText(editHtml), /接管|跟进中/);
		assert.doesNotMatch(editHtml, /role="checkbox"/);
	});
});

describe("SourcingListCard 共享与转化统计", () => {
	test("共享清单卡片展示组织末级名、创建人与各阶段人数，不画进度比例", () => {
		const html = renderToStaticMarkup(
			<Routed url="/lists">
				<SourcingListCard
					list={{
						id: "list-shared",
						name: "IBG 算法核心岗位联合寻访",
						description: "跨团队联合推进算法岗位",
						members: 7,
						pending: 3,
						inProgress: 2,
						advanced: 1,
						dueFollow: 2,
						visibility: "org",
						orgPath: "示例科技>技术中心",
						ownerName: "陈思琪",
					}}
				/>
			</Routed>,
		);
		const text = visibleText(html);
		assert.match(text, /组织共享 · 技术中心/);
		assert.match(text, /由 陈思琪 创建/);
		assert.match(text, /2 待跟进/);
		assert.match(text, /3 待评估/);
		assert.match(text, /2 跟进中/);
		assert.match(text, /1 已推进/);
		assert.doesNotMatch(html, /role="progressbar"|aria-valuenow/);
	});

	test("成员全部暂不考虑时如实说明，空清单提示加人，归档不列计数", () => {
		const card = (
			overrides: Partial<Parameters<typeof SourcingListCard>[0]["list"]>,
		) =>
			visibleText(
				renderToStaticMarkup(
					<Routed url="/lists">
						<SourcingListCard
							list={{
								id: "l",
								name: "合成清单",
								members: 2,
								pending: 0,
								inProgress: 0,
								advanced: 0,
								dueFollow: 0,
								visibility: "private",
								...overrides,
							}}
						/>
					</Routed>,
				),
			);
		assert.match(card({}), /全部暂不考虑/);
		assert.match(card({ members: 0 }), /待加入候选人/);
		const archived = card({ active: false, pending: 2 });
		assert.match(archived, /已归档/);
		assert.doesNotMatch(archived, /待评估/);
	});
});

test("数据覆盖主区展示业务覆盖，解析进度只在管理员拿到时另起一行", () => {
	const render = (overview: Parameters<typeof DataCoverage>[0]["overview"]) =>
		visibleText(renderToStaticMarkup(<DataCoverage overview={overview} />));
	const text = render(SAMPLE_OVERVIEW);
	for (const label of [
		"人才覆盖",
		"外部候选人",
		"缺少面评",
		"社招 13",
		"解析进度",
		"经历段 80",
		"已解析 60",
		"待解析 20",
	])
		assert.ok(text.includes(label), label);
	const hr = render({ ...SAMPLE_OVERVIEW, parsing: null });
	assert.match(hr, /外部候选人/);
	assert.doesNotMatch(hr, /解析进度|经历段|已解析|待解析/);
	const coe = render({
		...SAMPLE_OVERVIEW,
		totalPeople: 29,
		externalPeople: 0,
		byRecruitment: {},
		parsing: null,
	});
	assert.doesNotMatch(coe, /外部候选人|外部来源/);
});

describe("PersonLists 阶段徽章与共享微标", () => {
	test("展示每个已加入清单的推进阶段与共享微标", () => {
		const html = renderToStaticMarkup(
			<Routed url="/p/P1">
				<PersonLists
					data={{
						members: [
							{
								id: "l-shared",
								name: "IBG 算法联合寻访",
								stage: "已推进",
								visibility: "org",
								canRemove: false,
							},
							{
								id: "l-private",
								name: "我的储备清单",
								stage: "跟进中",
								visibility: "private",
								canRemove: true,
							},
						],
						matches: [],
					}}
					person="P1"
				/>
			</Routed>,
		);
		const text = visibleText(html);
		assert.match(text, /IBG 算法联合寻访/);
		assert.match(text, /已推进/);
		assert.match(text, /共享/);
		assert.match(text, /我的储备清单/);
		assert.match(text, /跟进中/);
		assert.match(html, /移出「我的储备清单」/);
		assert.doesNotMatch(html, /移出「IBG 算法联合寻访」/);
	});
});

describe("ListWorkspace 协作者只读头部与阶段看板", () => {
	const sharedBoardProps = {
		boardTruncated: false,
		boardLimit: 200,
		list: {
			id: "list-shared",
			name: "IBG 算法核心岗位联合寻访",
			brief: "跨团队推进算法核心岗位",
			status: "active" as const,
			visibility: "org" as const,
			orgPath: "示例科技>技术中心",
			ownerName: "陈思琪",
			isOwner: false,
			members: 3,
			pending: 1,
			inProgress: 1,
			advanced: 1,
			dueFollow: 2,
			root: null,
			turn: null,
			title: "",
			canEditMembers: true,
			canRemoveMembers: false,
			criteriaLabels: ["算法研发"],
		},
		externalMembers: 1,
		owners: [],
		table: {
			rows: [
				{
					personId: "P-EXT",
					empId: null,
					accessKey: "",
					name: "周明远",
					dept: "",
					title: "资深大模型推理架构师",
					level: "",
					talentType: "外部候选人",
					recentCompany: "云枢智能",
					ownerId: "u-other",
					ownerName: "陈思琪",
					ownerProtected: true,
					intent: "推进中",
					touched: "2026-11-28",
					follow: "2026-12-10",
					stage: "跟进中" as const,
					note: "待终面",
					updatedByName: "林琳",
					added: "2026-11-20",
				},
				{
					personId: "P-INT",
					empId: "E1008",
					accessKey: "",
					name: "高砚秋",
					dept: "数据平台部",
					title: "算法专家",
					level: "P8",
					talentType: "在职员工",
					recentCompany: "",
					ownerId: null,
					ownerName: "",
					ownerProtected: false,
					intent: "",
					touched: null,
					follow: null,
					stage: "已推进" as const,
					note: "内部转岗确认",
					updatedByName: "",
					added: "2026-11-20",
				},
				{
					personId: "P-FREE",
					empId: null,
					accessKey: "",
					name: "沈未名",
					dept: "",
					title: "推荐算法工程师",
					level: "",
					talentType: "外部候选人",
					recentCompany: "合成数科",
					ownerId: null,
					ownerName: "",
					ownerProtected: false,
					intent: "开放可聊",
					touched: "2026-11-25",
					follow: "2026-12-01",
					stage: "待评估" as const,
					note: "",
					updatedByName: "",
					added: "2026-11-21",
				},
			],
			page: 1,
			pages: 1,
			from: 1,
			total: 3,
		},
	};

	test("协作者进入共享清单隐藏设置与关联搜索入口，表格展示推进阶段与跟进人", () => {
		const html = renderToStaticMarkup(
			<Routed url="/lists/list-shared">
				<ListWorkspace
					{...sharedBoardProps}
					external
					search={{}}
					today="2026-12-02"
				/>
			</Routed>,
		);
		const text = visibleText(html);
		assert.match(text, /组织共享 · 技术中心 · 由 陈思琪 创建/);
		assert.match(text, /共 3 人 · 1 待评估 · 1 跟进中 · 1 已推进 · 2 待跟进/);
		assert.match(text, /本清单阶段/);
		assert.match(text, /求职意向/);
		assert.doesNotMatch(text, /推进阶段/);
		assert.match(text, /全部跟进人/);
		assert.match(text, /已推进/);
		assert.match(text, /跟进中/);
		assert.match(text, /由 林琳 更新/);
		assert.doesNotMatch(html, /前往关联搜索|更多清单操作|编辑清单名称/);
		// 跟进日期下拉已含「今日及逾期」，不再另放一个待跟进按钮
		assert.equal(text.match(/待跟进/g)?.length, 1);
		// 维护者可勾选外部候选人，在职员工没有勾选框；未分配的外部候选人行内可认领或分配
		assert.match(html, /aria-label="选择本页外部候选人"/);
		assert.match(html, /aria-label="选择周明远"/);
		assert.match(html, /aria-label="选择沈未名"/);
		assert.doesNotMatch(html, /aria-label="选择高砚秋"/);
		assert.match(html, /aria-label="为沈未名分配跟进人"/);
		assert.doesNotMatch(html, /aria-label="为周明远分配跟进人"/);

		const readOnly = renderToStaticMarkup(
			<Routed
				root={{
					user: {
						id: "reader",
						name: "只读顾问",
						username: "reader",
						admin: false,
						poolAccess: "read",
						touchAssist: false,
						orgs: ["示例科技"],
					},
				}}
				url="/lists/list-shared"
			>
				<ListWorkspace
					{...sharedBoardProps}
					external
					search={{}}
					today="2026-12-02"
				/>
			</Routed>,
		);
		assert.doesNotMatch(readOnly, /aria-label="选择|分配跟进人"/);
		assert.match(visibleText(readOnly), /未分配/);
	});

	test("看板视图按岗位推进阶段展示在职与外部成员泳道", () => {
		const html = renderToStaticMarkup(
			<Routed url="/lists/list-shared?view=board">
				<ListWorkspace
					{...sharedBoardProps}
					external
					search={{ view: "board" }}
					today="2026-12-02"
				/>
			</Routed>,
		);
		const text = visibleText(html);
		for (const stage of ["待评估", "跟进中", "已推进"])
			assert.match(text, new RegExp(stage));
		assert.match(text, /周明远/);
		assert.match(text, /高砚秋/);
		assert.match(text, /由 陈思琪 跟进/);
	});
});

describe("PoolBoard 跟进人筛选与展示", () => {
	test("成员表区分我负责、他人负责与未分配，并展示跟进人筛选", () => {
		const rows = [
			{
				personId: "P1",
				name: "周明远",
				company: "云枢智能",
				title: "架构师",
				ownerId: "sample-admin",
				ownerName: "演示管理员",
				ownerProtected: true,
				lastTouchedAt: "2026-11-28",
				talentType: "外部候选人",
				touchIntent: "推进中",
				nextFollowUpAt: "2026-12-10",
				latestNotes: "",
			},
			{
				personId: "P2",
				name: "顾延林",
				company: "星澜科技",
				title: "技术负责人",
				ownerId: "colleague-1",
				ownerName: "陈思琪",
				ownerProtected: false,
				lastTouchedAt: "2026-11-27",
				talentType: "外部候选人",
				touchIntent: "积极看机会",
				nextFollowUpAt: null,
				latestNotes: "",
			},
			{
				personId: "P3",
				name: "方叙白",
				company: "明德大学",
				title: "算法实习生",
				ownerId: null,
				ownerName: "",
				ownerProtected: false,
				lastTouchedAt: null,
				talentType: "外部候选人",
				touchIntent: "未触达",
				nextFollowUpAt: null,
				latestNotes: "",
			},
		];
		const html = renderToStaticMarkup(
			<Routed url="/pools">
				<PoolBoard
					actions={NOOP_POOL_ACTIONS}
					board={{
						owners: [{ id: "colleague-1", name: "陈思琪", count: 1 }],
						counts: { totalMembers: 3, pendingImports: 0 },
						pools: [
							{
								id: "external",
								name: "外部人才池",
								org_path: null,
								created: "2026-10-01",
								creator: "系统",
								members: 3,
							},
						],
						q: "",
						selected: "external",
						list: {
							tab: "members",
							table: tablePage(rows, 3, pageAt(3, 1)),
						},
					}}
					target={poolSearch({})}
				/>
			</Routed>,
		);
		const text = visibleText(html);
		assert.match(text, /全部跟进人/);
		assert.match(text, /我负责/);
		assert.match(text, /陈思琪/);
		assert.match(text, /未分配/);
		// 人才池只做资产库：没有个人待办视图，也没有和筛选条重复的概览胶囊
		assert.doesNotMatch(text, /待我跟进|活跃意向/);
		assert.doesNotMatch(html, /池内跟进概览/);
		for (const filter of ["跟进人", "求职意向", "跟进日期", "排序"])
			assert.match(html, new RegExp(`aria-label="${filter}"`));

		// 单池内组合「我负责的、今日及逾期」只是筛选，仍停在这个池
		const singlePoolDueHtml = renderToStaticMarkup(
			<Routed url="/pools?poolId=external&owner=mine&follow=due">
				<PoolBoard
					actions={NOOP_POOL_ACTIONS}
					board={{
						owners: [{ id: "colleague-1", name: "陈思琪", count: 1 }],
						counts: { totalMembers: 3, pendingImports: 0 },
						pools: [
							{
								id: "external",
								name: "外部人才池",
								org_path: null,
								created: "2026-10-01",
								creator: "系统",
								members: 3,
							},
						],
						q: "",
						selected: "external",
						list: {
							tab: "members",
							table: tablePage(rows.slice(0, 1), 1, pageAt(1, 1)),
						},
					}}
					target={poolSearch({
						poolId: "external",
						owner: "mine",
						follow: "due",
					})}
				/>
			</Routed>,
		);
		assert.match(visibleText(singlePoolDueHtml), /今日及逾期/);
		assert.doesNotMatch(visibleText(singlePoolDueHtml), /待我跟进/);
	});
});
