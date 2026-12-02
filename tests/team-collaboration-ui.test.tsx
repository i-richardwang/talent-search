import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
	SourcingFunnelOverview,
	TalentOperationsOverview,
} from "#/components/operations-overview";
import { PersonLists } from "#/components/person-lists";
import { PersonOwner } from "#/components/person-owner";
import { TouchForm } from "#/components/person-touches";
import { PoolPermissions } from "#/components/pool-permissions";
import { SourcingListCard } from "#/components/sourcing-list-card";
import { pageAt, tablePage } from "#/lib/paging";
import { emptyStageCounts } from "#/lib/sourcing-list";
import { ListWorkspace } from "#/routes/lists/$listId/-list-workspace";
import { type PoolActions, PoolBoard } from "#/routes/pools/-pool-board";
import { poolSearch } from "#/routes/pools/-search";
import type { OperationsOverview } from "#/server/operations";
import { Routed } from "../scripts/design-system/preview/routed";
import { visibleText } from "./render";

const NOOP_POOL_ACTIONS: PoolActions = {
	decide: async () => {},
	upload: async () => {},
	draftTouch: async (_person, text, today) => ({ touched: today, notes: text }),
	recordTouch: async () => {},
	savePool: async () => {},
	orgs: async () => [],
	refresh: () => {},
};

const SAMPLE_OVERVIEW: OperationsOverview = {
	coverage: {
		totalPeople: 49,
		employees: 29,
		externalPeople: 20,
		byRecruitment: { 社招: 13, 校招: 2, 主动寻访: 4, 实习: 1 },
		withInterviews: 4,
		withEvaluations: 3,
	},
	outreach: {
		assignedOwners: 8,
		contacted: 14,
		dueFollow: 3,
		byIntent: { 推进中: 3, 积极看机会: 4, 开放可聊: 5, 未触达: 6 },
	},
	funnel: {
		activeLists: 4,
		totalMemberships: 18,
		totalUniquePeople: 12,
		membershipsByStage: {
			待评估: 6,
			待联系: 4,
			沟通中: 3,
			面试中: 3,
			已转化: 1,
			暂缓: 1,
		},
		uniquePeopleByStage: {
			待评估: 5,
			待联系: 3,
			沟通中: 3,
			面试中: 2,
			已转化: 1,
			暂缓: 1,
		},
	},
};

describe("PersonOwner 防撞单与归属状态", () => {
	test("无人负责时展示未分配与认领跟进入口", () => {
		const html = renderToStaticMarkup(
			<Routed url="/p/P1">
				<PersonOwner
					owner={{
						id: null,
						name: "",
						canClaim: true,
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
						canClaim: false,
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

	test("他人负责时展示防撞单提示，普通维护者不显示强占操作，管理员显示接管与转交", () => {
		const nonAdminHtml = renderToStaticMarkup(
			<Routed url="/p/P1">
				<PersonOwner
					owner={{
						id: "u-other",
						name: "陈思琪",
						canClaim: false,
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
		assert.match(nonAdminText, /避免重复触达/);
		assert.doesNotMatch(nonAdminText, /接管|认领跟进|转交|释放/);

		const adminHtml = renderToStaticMarkup(
			<Routed url="/p/P1">
				<PersonOwner
					owner={{
						id: "u-other",
						name: "陈思琪",
						canClaim: true,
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

	test("登记联系表单在他人负责时展示温和防撞单提示，本人负责或编辑已有记录不提示", () => {
		const otherHtml = renderToStaticMarkup(
			<PoolPermissions
				value={{ assist: false, operate: true, viewerId: "u-1" }}
			>
				<TouchForm
					owner={{ id: "u-other", name: "陈思琪" }}
					save={async () => {}}
				/>
			</PoolPermissions>,
		);
		assert.match(
			visibleText(otherHtml),
			/当前由 陈思琪 跟进，登记新联系不会自动变更跟进人/,
		);

		const selfHtml = renderToStaticMarkup(
			<PoolPermissions
				value={{ assist: false, operate: true, viewerId: "u-1" }}
			>
				<TouchForm
					owner={{ id: "u-1", name: "我自己" }}
					save={async () => {}}
				/>
			</PoolPermissions>,
		);
		assert.doesNotMatch(visibleText(selfHtml), /不会自动变更跟进人/);

		const editHtml = renderToStaticMarkup(
			<PoolPermissions
				value={{ assist: false, operate: true, viewerId: "u-1" }}
			>
				<TouchForm
					initial={{ touched: "2026-11-20", notes: "已有备注" }}
					owner={{ id: "u-other", name: "陈思琪" }}
					save={async () => {}}
				/>
			</PoolPermissions>,
		);
		assert.doesNotMatch(visibleText(editHtml), /不会自动变更跟进人/);
	});
});

describe("SourcingListCard 共享与转化统计", () => {
	test("共享清单卡片展示组织末级名、创建人、推进进度与已转化计数", () => {
		const html = renderToStaticMarkup(
			<Routed url="/lists">
				<SourcingListCard
					list={{
						id: "list-shared",
						name: "IBG 算法核心岗位联合寻访",
						description: "跨团队联合推进算法岗位",
						members: 7,
						inProgress: 2,
						converted: 1,
						dueFollow: 2,
						visibility: "org",
						orgPath: "示例科技>技术中心",
						ownerName: "陈思琪",
						isOwner: false,
					}}
				/>
			</Routed>,
		);
		const text = visibleText(html);
		assert.match(text, /组织共享 · 技术中心/);
		assert.match(text, /由 陈思琪 创建/);
		assert.match(text, /2 待跟进/);
		assert.match(text, /2 推进中/);
		assert.match(text, /1 已转化/);
		// 进度条按 inProgress + converted = 3 / 7 计算
		assert.match(html, /aria-valuenow="3"/);
		assert.match(html, /aria-valuemax="7"/);
	});
});

describe("OperationsOverview 漏斗与权限裁剪", () => {
	test("寻访转化漏斗展示进行中清单数与各阶段计数，无进行中清单时不渲染", () => {
		const html = renderToStaticMarkup(
			<SourcingFunnelOverview funnel={SAMPLE_OVERVIEW.funnel} />,
		);
		const text = visibleText(html);
		assert.match(text, /寻访转化漏斗/);
		assert.match(text, /4 份进行中清单/);
		assert.match(text, /18 人次（12 人）/);
		for (const stage of [
			"待评估",
			"待联系",
			"沟通中",
			"面试中",
			"已转化",
			"暂缓",
		])
			assert.match(text, new RegExp(stage));

		const emptyHtml = renderToStaticMarkup(
			<SourcingFunnelOverview
				funnel={{
					activeLists: 0,
					totalMemberships: 0,
					totalUniquePeople: 0,
					membershipsByStage: emptyStageCounts(),
					uniquePeopleByStage: emptyStageCounts(),
				}}
			/>,
		);
		assert.equal(emptyHtml, "");
	});

	test("人员总库概览对有外池账号展示覆盖与触达运营，对 COE 纯内部账号隐藏外池卡片", () => {
		const fullHtml = renderToStaticMarkup(
			<TalentOperationsOverview overview={SAMPLE_OVERVIEW} />,
		);
		const fullText = visibleText(fullHtml);
		assert.match(fullText, /人才覆盖/);
		assert.match(fullText, /触达运营/);
		assert.match(fullText, /外部候选人/);
		assert.match(fullText, /已分配跟进人/);
		assert.match(fullText, /社招 13/);
		assert.match(fullText, /校招 2/);
		assert.match(fullText, /有效面评/);

		const coeHtml = renderToStaticMarkup(
			<TalentOperationsOverview
				overview={{
					coverage: {
						totalPeople: 29,
						employees: 29,
						externalPeople: 0,
						byRecruitment: {},
						withInterviews: 0,
						withEvaluations: 0,
					},
					outreach: {
						assignedOwners: 0,
						contacted: 0,
						dueFollow: 0,
						byIntent: {},
					},
					funnel: SAMPLE_OVERVIEW.funnel,
				}}
			/>,
		);
		const coeText = visibleText(coeHtml);
		assert.match(coeText, /人才覆盖/);
		assert.match(coeText, /在职员工/);
		assert.doesNotMatch(coeText, /触达运营|外部候选人|外部来源|已分配跟进人/);
	});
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
								stage: "面试中",
								visibility: "org",
								isOwner: false,
							},
							{
								id: "l-private",
								name: "我的储备清单",
								stage: "待联系",
								visibility: "private",
								isOwner: true,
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
		assert.match(text, /面试中/);
		assert.match(text, /共享/);
		assert.match(text, /我的储备清单/);
		assert.match(text, /待联系/);
	});
});

describe("ListWorkspace 协作者只读头部与阶段看板", () => {
	const sharedBoardProps = {
		list: {
			id: "list-shared",
			name: "IBG 算法核心岗位联合寻访",
			brief: "跨团队推进算法核心岗位",
			status: "active" as const,
			visibility: "org" as const,
			orgPath: "示例科技>技术中心",
			ownerName: "陈思琪",
			isOwner: false,
			members: 2,
			inProgress: 1,
			converted: 1,
			dueFollow: 0,
			stageCounts: { ...emptyStageCounts(), 面试中: 1, 已转化: 1 },
			root: null,
			turn: null,
			title: "",
			hasConditions: false,
		},
		funnel: {
			total: 2,
			internal: 1,
			external: 1,
			dueFollow: 0,
			inProgress: 1,
			converted: 1,
			stageCounts: { ...emptyStageCounts(), 面试中: 1, 已转化: 1 },
			byIntent: { 推进中: 1 },
		},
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
					intent: "推进中",
					touched: "2026-11-28",
					follow: "2026-12-10",
					stage: "面试中" as const,
					note: "待终面",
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
					intent: "",
					touched: null,
					follow: null,
					stage: "已转化" as const,
					note: "内部转岗确认",
					added: "2026-11-20",
				},
			],
			page: 1,
			pages: 1,
			from: 1,
			total: 2,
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
		assert.match(text, /推进阶段/);
		assert.match(text, /跟进人/);
		assert.match(text, /面试中/);
		assert.match(text, /已转化/);
		assert.doesNotMatch(html, /前往关联搜索|更多清单操作|编辑清单名称/);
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
		for (const stage of ["待评估", "待联系", "沟通中", "面试中", "已转化"])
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
						counts: { totalMembers: 3, dueFollow: 0, pendingImports: 0 },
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
	});
});
