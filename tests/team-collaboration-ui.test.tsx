import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PersonLists } from "#/components/person-lists";
import { OwnerMenu } from "#/components/person-owner";
import { TouchForm } from "#/components/person-touches";
import { PoolPermissions } from "#/components/pool-permissions";
import { SourcingListCard } from "#/components/sourcing-list-card";
import { pageAt, tablePage } from "#/lib/paging";
import { MEMBER_STAGES } from "#/lib/sourcing-list";
import { poolSearch } from "#/routes/-lib/pool-search";
import { ListWorkspace } from "#/routes/lists/$listId/-components/list-workspace";
import {
	type PoolActions,
	PoolBoard,
} from "#/routes/pools/-components/pool-board";
import type { PersonOwnerSummary } from "#/search/result";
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

describe("OwnerMenu 跟进人的取值", () => {
	const owner = (props: PersonOwnerSummary) =>
		renderToStaticMarkup(
			<Routed url="/p/P1">
				<PoolPermissions
					value={{
						admin: false,
						assist: false,
						operate: true,
						viewerId: "u-1",
					}}
				>
					<OwnerMenu owner={props} personId="P1" />
				</PoolPermissions>
			</Routed>,
		);
	// 跟进人只写「我」、人名或「未分配」，不写「由 X 跟进」「我负责」这类句式，保护期只在动手时提醒
	const FORBIDDEN =
		/由我|我负责|由 \S+ 跟进|避免重复触达|已过保护期|近期在跟进/;

	test("没人跟进时写未分配，能认领时点开换人", () => {
		const html = owner({
			id: null,
			name: "",
			activeProtection: false,
			claim: "direct",
			canTransfer: false,
			canRelease: false,
		});
		assert.equal(visibleText(html), "未分配");
		assert.match(html, /aria-label="跟进人，点开可换人"/);
	});

	test("自己跟进时写「我」", () => {
		const html = owner({
			id: "u-1",
			name: "陈思琪",
			activeProtection: true,
			claim: null,
			canTransfer: true,
			canRelease: true,
		});
		assert.equal(visibleText(html), "我");
		assert.doesNotMatch(visibleText(html), FORBIDDEN);
	});

	test("别人跟进时只写人名，保护期不常驻；什么都不能做时只是一个名字", () => {
		const html = owner({
			id: "u-other",
			name: "陈思琪",
			activeProtection: true,
			claim: "confirm",
			canTransfer: false,
			canRelease: false,
		});
		assert.equal(visibleText(html), "陈思琪");
		assert.match(html, /aria-label="跟进人，点开可换人"/);
		const readOnly = owner({
			id: "u-other",
			name: "陈思琪",
			activeProtection: false,
			claim: null,
			canTransfer: false,
			canRelease: false,
		});
		assert.equal(visibleText(readOnly), "陈思琪");
		assert.doesNotMatch(readOnly, /aria-label="跟进人/);
	});
});

describe("TouchForm 接管选择", () => {
	test("登记联系表单在他人负责时给出接管选择：保护期外默认接管，保护期内须确认沟通", () => {
		const otherHtml = renderToStaticMarkup(
			<PoolPermissions
				value={{ admin: false, assist: false, operate: true, viewerId: "u-1" }}
			>
				<TouchForm
					owner={{ id: "u-other", name: "陈思琪", activeProtection: true }}
					save={async () => {}}
				/>
			</PoolPermissions>,
		);
		assert.match(
			visibleText(otherHtml),
			/陈思琪 近期在跟进，联系前先和对方沟通，免得重复打扰候选人/,
		);
		assert.match(visibleText(otherHtml), /已和 陈思琪 沟通过，同时接手跟进/);
		assert.match(otherHtml, /role="checkbox"[^>]*aria-checked="false"/);
		assert.doesNotMatch(visibleText(otherHtml), /不会自动变更跟进人/);

		const expiredOtherHtml = renderToStaticMarkup(
			<PoolPermissions
				value={{ admin: false, assist: false, operate: true, viewerId: "u-1" }}
			>
				<TouchForm
					owner={{ id: "u-other", name: "陈思琪", activeProtection: false }}
					save={async () => {}}
				/>
			</PoolPermissions>,
		);
		// 过了保护期不提醒，接手的那一项写明接的是谁的跟进
		assert.doesNotMatch(visibleText(expiredOtherHtml), /近期在跟进|保护期/);
		assert.match(visibleText(expiredOtherHtml), /同时接手 陈思琪 的跟进/);
		assert.match(expiredOtherHtml, /role="checkbox"[^>]*aria-checked="true"/);
		assert.doesNotMatch(visibleText(expiredOtherHtml), /不会自动变更跟进人/);

		const selfHtml = renderToStaticMarkup(
			<PoolPermissions
				value={{ admin: false, assist: false, operate: true, viewerId: "u-1" }}
			>
				<TouchForm
					owner={{ id: "u-1", name: "我自己", activeProtection: true }}
					save={async () => {}}
				/>
			</PoolPermissions>,
		);
		assert.doesNotMatch(visibleText(selfHtml), /接手|接管|跟进中|已过保护期/);
		assert.doesNotMatch(selfHtml, /role="checkbox"/);

		const editHtml = renderToStaticMarkup(
			<PoolPermissions
				value={{ admin: false, assist: false, operate: true, viewerId: "u-1" }}
			>
				<TouchForm
					initial={{ touched: "2026-11-20", notes: "已有备注" }}
					owner={{ id: "u-other", name: "陈思琪", activeProtection: true }}
					save={async () => {}}
				/>
			</PoolPermissions>,
		);
		assert.doesNotMatch(visibleText(editHtml), /接手|接管|跟进中/);
		assert.doesNotMatch(editHtml, /role="checkbox"/);
	});
});

describe("SourcingListCard", () => {
	test("只写清单名，组织共享的多一个「组织共享」，不写人数", () => {
		const card = (visibility: "org" | "private") =>
			visibleText(
				renderToStaticMarkup(
					<Routed url="/lists">
						<SourcingListCard
							list={{
								id: "list-shared",
								name: "IBG 算法核心岗位联合寻访",
								visibility,
							}}
						/>
					</Routed>,
				),
			);
		assert.equal(card("org"), "IBG 算法核心岗位联合寻访 组织共享");
		assert.equal(card("private"), "IBG 算法核心岗位联合寻访");
	});
});

describe("PersonLists 阶段徽章与组织共享微标", () => {
	test("展示每个已加入清单的推进阶段，组织共享的清单写「组织共享」，私有的不写", () => {
		const html = renderToStaticMarkup(
			<Routed url="/p/P1">
				<PersonLists
					data={{
						members: [
							{
								id: "l-shared",
								name: "IBG 算法联合寻访",
								stage: "已推荐",
								note: "",
								updatedByName: "",
								visibility: "org",
								canRemove: false,
							},
							{
								id: "l-private",
								name: "我的储备清单",
								stage: "跟进中",
								note: "",
								updatedByName: "",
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
		assert.match(text, /已推荐/);
		assert.equal(text.split("组织共享").length - 1, 1);
		assert.doesNotMatch(text, /私有/);
		assert.match(text, /我的储备清单/);
		assert.match(text, /跟进中/);
		assert.match(html, /移出「我的储备清单」/);
		assert.doesNotMatch(html, /移出「IBG 算法联合寻访」/);
	});
});

describe("ListWorkspace 协作者看到的清单", () => {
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
			isOwner: false,
			members: 3,
			root: null,
			turn: null,
			title: "大模型推理、推荐算法（加分）",
			canEditMembers: true,
			canRemoveMembers: false,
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
					talentType: "外部候选人",
					curDept: "",
					curTitle: "",
					curLevel: "",
					recentCompany: "云枢智能",
					recentTitle: "资深大模型推理架构师",
					ownerId: "u-other",
					ownerName: "陈思琪",
					ownerProtected: true,
					touchIntent: "流程中",
					lastTouchedAt: "2026-11-28",
					nextFollowUpAt: "2026-12-10",
					stage: "跟进中" as const,
					note: "待终面",
					updatedByName: "林琳",
				},
				{
					personId: "P-INT",
					empId: "E1008",
					accessKey: "",
					name: "高砚秋",
					talentType: "在职员工",
					curDept: "数据平台部",
					curTitle: "算法专家",
					curLevel: "P8",
					recentCompany: "",
					recentTitle: "",
					ownerId: null,
					ownerName: "",
					ownerProtected: false,
					touchIntent: "",
					lastTouchedAt: null,
					nextFollowUpAt: null,
					stage: "已推荐" as const,
					note: "内部转岗确认",
					updatedByName: "",
				},
				{
					personId: "P-FREE",
					empId: null,
					accessKey: "",
					name: "沈未名",
					talentType: "外部候选人",
					curDept: "",
					curTitle: "",
					curLevel: "",
					recentCompany: "合成数科",
					recentTitle: "推荐算法工程师",
					ownerId: null,
					ownerName: "",
					ownerProtected: false,
					touchIntent: "开放可聊",
					lastTouchedAt: "2026-11-25",
					nextFollowUpAt: "2026-12-01",
					stage: "待评估" as const,
					note: "",
					updatedByName: "",
				},
			],
			page: 1,
			pages: 1,
			from: 1,
			total: 3,
		},
	};

	test("协作者只看到关联搜索的条件标签、看不到清单设置，表格写阶段、下次跟进、跟进人和清单备注", () => {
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
		assert.match(text, /寻访清单 IBG 算法核心岗位联合寻访 组织共享/);
		// 人数只在名单的表脚写一次（只有一页时不写），没有阶段分布和署名
		assert.doesNotMatch(text, /共 3 人|待评估 ·|由 陈思琪 创建|由 林琳 更新/);
		// 关联搜索只给协作者条件标签，不是通往那次搜索的链接
		assert.match(text, /关联搜索：大模型推理、推荐算法（加分）/);
		assert.doesNotMatch(html, /href="\/s\//);
		assert.deepEqual(
			[...html.matchAll(/<th[^>]*>(.*?)<\/th>/g)]
				.map(([, head = ""]) => visibleText(head))
				.filter(Boolean),
			["人员", "阶段", "下次跟进", "跟进人", "清单备注"],
		);
		for (const filter of ["阶段", "求职意向", "跟进人"])
			assert.match(
				html,
				new RegExp(`class="ui-filter-button"[^>]*>${filter}<`),
			);
		assert.doesNotMatch(html, /编辑清单名称|清单设置/);
		// 员工和外部候选人都能勾选；员工那一行的跟进格空着，登记联系停用
		assert.match(html, /aria-label="选择本页全部"/);
		for (const name of ["周明远", "沈未名", "高砚秋"])
			assert.match(html, new RegExp(`aria-label="选择${name}"`));
		assert.match(text, /陈思琪/);
		assert.match(text, /未分配/);
		assert.doesNotMatch(text, /由 陈思琪 跟进/);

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
		assert.doesNotMatch(readOnly, /aria-label="选择|分配跟进人|登记联系/);
		assert.match(visibleText(readOnly), /未分配/);
	});

	test("创建人在岗位说明下面看到需求原话，点了回到那次搜索；关联搜索只有这一个入口", () => {
		const html = renderToStaticMarkup(
			<Routed url="/lists/list-shared">
				<ListWorkspace
					{...sharedBoardProps}
					external
					list={{
						...sharedBoardProps.list,
						isOwner: true,
						root: "turn-root",
						title: "找大模型推理方向的算法负责人",
						turn: "turn-tail",
					}}
					search={{}}
					today="2026-12-02"
				/>
			</Routed>,
		);
		assert.match(visibleText(html), /关联搜索： ?找大模型推理方向的算法负责人/);
		assert.equal(html.match(/href="\/s\/turn-tail"/g)?.length, 1);
	});

	test("看板四个阶段都直接成列，卡上写现在在哪做什么、不写阶段，别人跟进的写跟进人名字", () => {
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
		assert.deepEqual(
			[...html.matchAll(/<section aria-label="([^"]+)"/g)].map(([, l]) => l),
			[...MEMBER_STAGES],
		);
		const cards = [...html.matchAll(/<article[^>]*>(.*?)<\/article>/g)].map(
			([, card = ""]) => visibleText(card),
		);
		assert.deepEqual(cards, [
			"沈未名 合成数科 · 推荐算法工程师 逾期 1 天",
			"周明远 云枢智能 · 资深大模型推理架构师 12月10日 陈思琪",
			"高砚秋 数据平台部 · 算法专家 · P8",
		]);
		for (const card of cards)
			for (const stage of MEMBER_STAGES) assert.ok(!card.includes(stage), card);
		assert.doesNotMatch(visibleText(html), /由 陈思琪 跟进/);
	});
});

describe("PoolBoard 跟进人筛选与展示", () => {
	test("成员表的跟进人写「我」、人名或「未分配」，并有跟进人筛选", () => {
		const rows = [
			{
				personId: "P1",
				name: "周明远",
				curDept: "",
				curTitle: "",
				curLevel: "",
				recentCompany: "云枢智能",
				recentTitle: "架构师",
				ownerId: "sample-admin",
				ownerName: "演示管理员",
				ownerProtected: true,
				lastTouchedAt: "2026-11-28",
				talentType: "外部候选人",
				touchIntent: "流程中",
				nextFollowUpAt: "2026-12-10",
				latestNotes: "",
			},
			{
				personId: "P2",
				name: "顾延林",
				curDept: "",
				curTitle: "",
				curLevel: "",
				recentCompany: "星澜科技",
				recentTitle: "技术负责人",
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
				curDept: "",
				curTitle: "",
				curLevel: "",
				recentCompany: "明德大学",
				recentTitle: "算法实习生",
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
						owners: [{ id: "colleague-1", name: "陈思琪" }],
						pendingImports: 0,
						pools: [{ id: "external", name: "外部人才池", org_path: null }],
						q: "",
						selected: "external",
						list: {
							tab: "members",
							table: tablePage(rows, 3, pageAt(3, 1)),
						},
					}}
					target={poolSearch({})}
					today="2026-12-02"
				/>
			</Routed>,
		);
		const text = visibleText(html);
		assert.match(text, /(^| )我( |$)/);
		assert.match(text, /陈思琪/);
		assert.match(text, /未分配/);
		assert.doesNotMatch(text, /我负责|由我/);
		// 人才池只做资产库：没有个人待办视图，也没有和筛选条重复的概览胶囊
		assert.doesNotMatch(text, /待我跟进|活跃意向/);
		assert.doesNotMatch(html, /池内跟进概览/);
		for (const filter of ["跟进人", "求职意向", "下次跟进", "排序"])
			assert.match(
				html,
				new RegExp(`class="ui-filter-button"[^>]*>${filter}<`),
			);

		// 单池内组合「我、今天及逾期」只是筛选，仍停在这个池
		const singlePoolDueHtml = renderToStaticMarkup(
			<Routed url="/pools?poolId=external&owner=mine&follow=due">
				<PoolBoard
					actions={NOOP_POOL_ACTIONS}
					board={{
						owners: [{ id: "colleague-1", name: "陈思琪" }],
						pendingImports: 0,
						pools: [{ id: "external", name: "外部人才池", org_path: null }],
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
					today="2026-12-02"
				/>
			</Routed>,
		);
		assert.match(visibleText(singlePoolDueHtml), /下次跟进：今天及逾期/);
		assert.doesNotMatch(visibleText(singlePoolDueHtml), /待我跟进/);
	});
});
