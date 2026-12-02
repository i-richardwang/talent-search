import assert from "node:assert/strict";
import { after, test } from "node:test";
import readExcelFile from "read-excel-file/node";
import { account, ORG, seed, setup } from "./fixture";

const stop = await setup({ corpusWriter: true });
after(stop);

const { pool } = await import("#/db");
const { withReadSnapshot } = await import("#/db/snapshot");
const { exportWorkbook } = await import("#/lib/export");
const { DEFAULT_POOL_ID } = await import("#/lib/talent-pool");
const { personData, personDetail } = await import("#/server/data");
const { operationsOverview } = await import("#/server/operations");
const { changePersonOwner, ownerCandidatesFor } = await import(
	"#/server/person-owners"
);
const { addTouch } = await import("#/server/person-touches");
const {
	changeList,
	homeLists,
	linkedLists,
	listBoard,
	listExportRows,
	listLists,
	personLists,
} = await import("#/server/sourcing-lists");
const { ensureDefaultPool, poolBoard } = await import("#/server/talent-pools");

const TECH_ORG = `${ORG}>研发部`;
const SALES_ORG = `${ORG}>销售部`;

async function addExternalCandidate({
	personId,
	name,
	poolId,
	addedBy,
	recruitment = "",
	company = "合成外企",
	title = "资深研发工程师",
}: {
	personId: string;
	name: string;
	poolId: string;
	addedBy: string;
	recruitment?: string;
	company?: string;
	title?: string;
}) {
	await pool.query(
		"insert into person(person_id,name) values($1,$2) on conflict(person_id) do nothing",
		[personId, name],
	);
	await pool.query(
		"insert into pool_member(pool_id,person_id,added_by,contacts) values($1,$2,$3,$4)",
		[
			poolId,
			personId,
			addedBy,
			JSON.stringify({ phone: "", email: "", wechat: "" }),
		],
	);
	const {
		rows: [profile],
	} = await pool.query<{ id: string }>(
		`insert into profile_source(person_id,source_kind,pool_id,created_by,recruitment,parsed)
		 values($1,'recruiting_batch',$2,$3,$4,$5) returning id`,
		[
			personId,
			poolId,
			addedBy,
			recruitment,
			JSON.stringify({
				name,
				education: "本科",
				school: "合成大学",
				major: "计算机",
				graduationYear: "2020",
				schoolTier: "",
				overseas: false,
				recruitment,
				contacts: { phone: "", email: "", wechat: "" },
				experiences: [],
			}),
		],
	);
	const {
		rows: [exp],
	} = await pool.query<{ id: number }>(
		`insert into experience(person_id,kind,start_date,end_date,company,title,description,months)
		 values($1,'external','2022-01-01','2024-12-31',$2,$3,'核心系统研发',36) returning id`,
		[personId, company, title],
	);
	if (profile && exp) {
		await pool.query(
			"insert into profile_experience(profile_id,person_id,experience_id) values($1,$2,$3)",
			[profile.id, personId, exp.id],
		);
	}
}

test("团队协作工作台：负责人防撞单、组织共享清单与轻量运营统计", async () => {
	await ensureDefaultPool();

	const admin = await account("collab-admin", [ORG]);
	const opA = await account("collab-op-a", [ORG]);
	const opB = await account("collab-op-b", [ORG]);
	const techOp = await account("collab-tech-op", [TECH_ORG]);
	const salesOp = await account("collab-sales-op", [SALES_ORG]);
	const readerOnly = await account("collab-reader", [ORG]);
	const coe = await account("collab-coe", [ORG]);
	const bannedOp = await account("collab-banned", [ORG]);

	await pool.query(
		"update auth_user set role='admin', name='管理员甲' where id=$1",
		[admin],
	);
	await pool.query("update auth_user set name='招聘顾问A' where id=$1", [opA]);
	await pool.query("update auth_user set name='招聘顾问B' where id=$1", [opB]);
	await pool.query("update auth_user set name='研发HRBP' where id=$1", [
		techOp,
	]);
	await pool.query("update auth_user set name='销售HRBP' where id=$1", [
		salesOp,
	]);
	await pool.query(
		"update auth_user set external_pool_access='read', name='只读观察员' where id=$1",
		[readerOnly],
	);
	await pool.query(
		"update auth_user set external_pool_access='none', name='内部COE' where id=$1",
		[coe],
	);
	await pool.query(
		"update auth_user set banned=true, name='已停用顾问' where id=$1",
		[bannedOp],
	);

	// 1. 建立组织池（研发部）与公共池
	const techPool = "pool-tech-only";
	await pool.query(
		"insert into talent_pool(id,name,visibility,org_path,created_by) values($1,'研发专属池','org',$2,$3)",
		[techPool, TECH_ORG, admin],
	);

	// 2. 造员工与外部候选人
	await seed([
		{
			personId: "EMP-TECH-1",
			name: "研发员工甲",
			org: TECH_ORG,
			curLevel: "P7",
			segments: [{ title: "平台架构师", months: 24 }],
		},
		{
			personId: "EMP-SALES-1",
			name: "销售员工乙",
			org: SALES_ORG,
			curLevel: "P6",
			segments: [{ title: "大客户经理", months: 18 }],
		},
		{
			// 兼具销售部在职身份与公共外部池身份，用来验证跨视角 CONTACTABLE_PEOPLE 与名片清空
			personId: "HYBRID-SALES",
			name: "双重身份丙",
			org: SALES_ORG,
			curLevel: "P6",
			segments: [{ title: "销售顾问", months: 12 }],
		},
	]);

	await addExternalCandidate({
		personId: "EXT-TECH-1",
		name: "外部研发一",
		poolId: techPool,
		addedBy: techOp,
		recruitment: "猎头推荐",
	});
	await addExternalCandidate({
		personId: "EXT-PUB-1",
		name: "外部公共二",
		poolId: DEFAULT_POOL_ID,
		addedBy: opA,
		recruitment: "",
	});
	await addExternalCandidate({
		personId: "HYBRID-SALES",
		name: "双重身份丙",
		poolId: DEFAULT_POOL_ID,
		addedBy: techOp,
		recruitment: "内推",
	});

	// 历史面试记录：EXT-TECH-1 有有效评价，EXT-PUB-1 只有无评价流程
	const {
		rows: [procWithEval],
	} = await pool.query<{ id: number }>(
		`insert into interview_process(person_id,external_id,recruitment,job_title,outcome,overall_score)
		 values('EXT-TECH-1','proc-1','社招','资深研发','通过未入职','4.5') returning id`,
	);
	assert.ok(procWithEval);
	await pool.query(
		`insert into interview_round(process_id,person_id,round_no,round_name,result,comment)
		 values($1,'EXT-TECH-1',1,'技术一面','通过','系统设计扎实')`,
		[procWithEval.id],
	);
	await pool.query(
		`insert into interview_process(person_id,external_id,recruitment,job_title,outcome,evaluation_missing)
		 values('EXT-PUB-1','proc-2','社招','后端研发','未面试',true)`,
	);

	// ========== 第一部分：person_owner 跟进负责人与防撞单 ==========

	// 初始状态：未认领
	const beforeOpA = await personData({ account: opA }, "EXT-TECH-1");
	assert.deepEqual(beforeOpA?.owner, {
		id: null,
		name: "",
		canClaim: true,
		canTransfer: false,
		canRelease: false,
	});
	const beforeAdmin = await personDetail({ account: admin }, "EXT-TECH-1");
	assert.deepEqual(beforeAdmin?.owner, {
		id: null,
		name: "",
		canClaim: true,
		canTransfer: true,
		canRelease: false,
	});
	const beforeReader = await personData({ account: readerOnly }, "EXT-TECH-1");
	assert.deepEqual(beforeReader?.owner, {
		id: null,
		name: "",
		canClaim: false,
		canTransfer: false,
		canRelease: false,
	});

	// 首次联系自动认领
	await addTouch(opA, "EXT-TECH-1", {
		touched: "2026-11-20",
		intent: "推进中",
		nextFollowUp: "2026-12-01",
		notes: "初次电话沟通意向良好",
	});
	const afterFirstTouch = await personData({ account: opA }, "EXT-TECH-1");
	assert.deepEqual(afterFirstTouch?.owner, {
		id: opA,
		name: "招聘顾问A",
		canClaim: false,
		canTransfer: true,
		canRelease: true,
	});

	// 二次他人联系不抢占原负责人
	await addTouch(opB, "EXT-TECH-1", {
		touched: "2026-11-25",
		intent: "开放可聊",
		nextFollowUp: "2026-12-01",
		notes: "补充同步薪资预期",
	});
	const afterSecondTouch = await personDetail({ account: opB }, "EXT-TECH-1");
	assert.deepEqual(afterSecondTouch?.owner, {
		id: opA,
		name: "招聘顾问A",
		canClaim: false,
		canTransfer: false,
		canRelease: false,
	});

	// 普通维护者认领冲突拒绝，并提示当前负责人姓名
	await assert.rejects(
		changePersonOwner(opB, { action: "claim", personId: "EXT-TECH-1" }),
		/招聘顾问A.*转交/,
	);

	// 管理员可强制接管
	const takenByAdmin = await changePersonOwner(admin, {
		action: "claim",
		personId: "EXT-TECH-1",
	});
	assert.deepEqual(takenByAdmin, { ownerId: admin, ownerName: "管理员甲" });

	// 可选转交人列表只返回未封禁、有维护权限且可见该外部候选人的账号
	const candidates = await ownerCandidatesFor(admin, "EXT-TECH-1");
	const candidateIds = new Set(candidates.map((c) => c.id));
	assert.ok(candidateIds.has(admin));
	assert.ok(candidateIds.has(opA));
	assert.ok(candidateIds.has(opB));
	assert.ok(candidateIds.has(techOp));
	assert.ok(!candidateIds.has(salesOp), "跨组织池无权查看者不得出现");
	assert.ok(!candidateIds.has(readerOnly), "只读账号不得出现");
	assert.ok(!candidateIds.has(coe), "关闭外部池账号不得出现");
	assert.ok(!candidateIds.has(bannedOp), "封禁账号不得出现");

	// 无权查看或只读账号查询候选转交人返回空
	assert.deepEqual(await ownerCandidatesFor(salesOp, "EXT-TECH-1"), []);
	assert.deepEqual(await ownerCandidatesFor(readerOnly, "EXT-TECH-1"), []);
	assert.deepEqual(await ownerCandidatesFor(coe, "EXT-TECH-1"), []);

	// 非当前负责人/非管理员不可转交
	await assert.rejects(
		changePersonOwner(opB, {
			action: "transfer",
			personId: "EXT-TECH-1",
			toUserId: opA,
		}),
		/仅当前跟进人或管理员/,
	);

	// 管理员转交给 opA 成功
	await changePersonOwner(admin, {
		action: "transfer",
		personId: "EXT-TECH-1",
		toUserId: opA,
	});

	// 拒绝转交给无权查看、只读、COE 或封禁账号
	for (const badTarget of [salesOp, readerOnly, coe, bannedOp]) {
		await assert.rejects(
			changePersonOwner(opA, {
				action: "transfer",
				personId: "EXT-TECH-1",
				toUserId: badTarget,
			}),
		);
	}

	// HYBRID-SALES：techOp 看不到销售部雇佣关系（视为外部候选人），可认领；
	// 但拒绝转交给把 HYBRID-SALES 视为在职员工的 salesOp 或 opA
	await changePersonOwner(techOp, {
		action: "claim",
		personId: "HYBRID-SALES",
	});
	await assert.rejects(
		changePersonOwner(techOp, {
			action: "transfer",
			personId: "HYBRID-SALES",
			toUserId: salesOp,
		}),
		/无权查看/,
	);
	await assert.rejects(
		changePersonOwner(techOp, {
			action: "transfer",
			personId: "HYBRID-SALES",
			toUserId: opA,
		}),
		/无权查看/,
	);
	// salesOp 看到 HYBRID-SALES 是员工，名片与详情均清空跟进人
	const hybridForSales = await personData({ account: salesOp }, "HYBRID-SALES");
	assert.equal(hybridForSales?.person.talentType, "在职员工");
	assert.deepEqual(hybridForSales?.owner, {
		id: null,
		name: "",
		canClaim: false,
		canTransfer: false,
		canRelease: false,
	});

	// RLS 隔离：COE 与跨组织账号无法通过 person_owner 直接读取
	const coeOwners = await withReadSnapshot({ account: coe }, (c) =>
		c.query("select * from person_owner"),
	);
	assert.equal(coeOwners.rowCount, 0);
	const salesTechOwner = await withReadSnapshot({ account: salesOp }, (c) =>
		c.query("select * from person_owner where person_id='EXT-TECH-1'"),
	);
	assert.equal(salesTechOwner.rowCount, 0);

	// 池成员列表返回 ownerId / ownerName 且支持按负责人筛选
	const minePool = await poolBoard(opA, {
		all: true,
		owner: "mine",
		tab: "members",
		page: 1,
		today: "2026-12-02",
	});
	assert.equal(minePool.list.tab, "members");
	assert.deepEqual(
		minePool.list.table.rows.map((r) => [r.personId, r.ownerId, r.ownerName]),
		[["EXT-TECH-1", opA, "招聘顾问A"]],
	);
	const unassignedPool = await poolBoard(opA, {
		all: true,
		owner: "unassigned",
		tab: "members",
		page: 1,
	});
	assert.equal(unassignedPool.list.tab, "members");
	assert.deepEqual(
		unassignedPool.list.table.rows.map((r) => r.personId),
		["EXT-PUB-1"],
	);
	const bySpecificOwner = await poolBoard(opB, {
		all: true,
		owner: opA,
		tab: "members",
		page: 1,
	});
	assert.equal(bySpecificOwner.list.tab, "members");
	assert.deepEqual(
		bySpecificOwner.list.table.rows.map((r) => r.personId),
		["EXT-TECH-1"],
	);
	// 转交后 owner: "mine" 与 owner: techOp 立即切换到新负责人，同时保留原有 mine(最新联系作者) 语义
	await changePersonOwner(opA, {
		action: "transfer",
		personId: "EXT-TECH-1",
		toUserId: techOp,
	});
	const techOwned = await poolBoard(techOp, {
		all: true,
		owner: "mine",
		tab: "members",
		page: 1,
	});
	assert.equal(techOwned.list.tab, "members");
	assert.deepEqual(techOwned.list.table.rows.map((r) => r.personId).sort(), [
		"EXT-TECH-1",
		"HYBRID-SALES",
	]);
	const opAOwned = await poolBoard(opA, {
		all: true,
		owner: "mine",
		tab: "members",
		page: 1,
	});
	assert.equal(opAOwned.list.tab, "members");
	assert.deepEqual(opAOwned.list.table.rows, []);
	const opBLatestTouch = await poolBoard(opB, {
		all: true,
		mine: true,
		tab: "members",
		page: 1,
	});
	assert.equal(opBLatestTouch.list.tab, "members");
	assert.deepEqual(
		opBLatestTouch.list.table.rows.map((r) => r.personId),
		["EXT-TECH-1"],
	);

	// 非当前跟进人不可释放，当前跟进人释放后他人可重新认领
	await assert.rejects(
		changePersonOwner(opB, { action: "release", personId: "EXT-TECH-1" }),
		/仅当前跟进人或管理员/,
	);
	await changePersonOwner(techOp, {
		action: "release",
		personId: "EXT-TECH-1",
	});
	assert.equal(
		(await personData({ account: techOp }, "EXT-TECH-1"))?.owner.id,
		null,
	);
	await changePersonOwner(opB, { action: "claim", personId: "EXT-TECH-1" });
	assert.equal(
		(await personData({ account: opB }, "EXT-TECH-1"))?.owner.id,
		opB,
	);

	// ========== 第二部分：组织共享寻访清单 + 岗位级推进阶段 ==========

	// techOp 拥有一条私有搜索链
	const privateRoot = "tech-private-root";
	await pool.query(
		"insert into search_turn(id,owner_id,root_turn_id,raw_text,spec,attempt,attempt_started_at,trace,attempt_done) values($1,$2,$1,$3,$4,'test-attempt',now(),'[]',true)",
		[
			privateRoot,
			techOp,
			"寻找研发部核心架构师",
			{
				query: {
					conditions: [
						{
							id: "c1",
							from: "person",
							mode: "must",
							label: "高职级",
							where: "p.level_band = :v",
							params: { v: "P7" },
						},
					],
				},
			},
		],
	);

	// 越权组织路径与不合法私有组织组合均被拒绝
	await assert.rejects(
		changeList(techOp, {
			action: "create",
			name: "越权集团清单",
			brief: "",
			root: null,
			visibility: "org",
			orgPath: ORG,
			people: [],
		}),
		/权限范围内/,
	);
	await assert.rejects(
		changeList(techOp, {
			action: "create",
			name: "越权销售清单",
			brief: "",
			root: null,
			visibility: "org",
			orgPath: SALES_ORG,
			people: [],
		}),
		/权限范围内/,
	);
	await assert.rejects(
		changeList(techOp, {
			action: "create",
			name: "私有带组织",
			brief: "",
			root: null,
			visibility: "private",
			orgPath: TECH_ORG,
			people: [],
		}),
		/私有清单/,
	);

	// techOp 创建研发部共享清单并关联自己的私有搜索链（测试 orgPath 规范化）
	const { list: sharedList, added: sharedAdded } = await changeList(techOp, {
		action: "create",
		name: "研发架构师重点寻访",
		brief: "Q4 核心架构师岗位",
		root: privateRoot,
		visibility: "org",
		orgPath: ` ${ORG} > 研发部 `,
		people: ["EMP-TECH-1", "EXT-TECH-1", "EXT-PUB-1"],
	});
	assert.equal(sharedAdded, 3);

	// 创建人视角：可见自身私有搜索链与完整成员
	const creatorLists = await listLists(techOp, "2026-12-02");
	const creatorShared = creatorLists.find((l) => l.id === sharedList);
	assert.ok(creatorShared);
	assert.equal(creatorShared.isOwner, true);
	assert.equal(creatorShared.visibility, "org");
	assert.equal(creatorShared.orgPath, TECH_ORG);
	assert.equal(creatorShared.ownerName, "研发HRBP");
	assert.equal(creatorShared.root, privateRoot);
	assert.equal(creatorShared.turn, privateRoot);
	assert.equal(creatorShared.title, "寻找研发部核心架构师");
	assert.equal(creatorShared.hasConditions, true);
	assert.equal(creatorShared.members, 3);

	// 上级账号 opA：可见共享清单，但绝不泄露创建人的私有搜索链
	const opALists = await listLists(opA, "2026-12-02");
	const opAShared = opALists.find((l) => l.id === sharedList);
	assert.ok(opAShared);
	assert.equal(opAShared.isOwner, false);
	assert.equal(opAShared.visibility, "org");
	assert.equal(opAShared.orgPath, TECH_ORG);
	assert.equal(opAShared.ownerName, "研发HRBP");
	assert.equal(opAShared.root, null);
	assert.equal(opAShared.turn, null);
	assert.equal(opAShared.title, "");
	assert.equal(opAShared.hasConditions, false);
	assert.equal(opAShared.members, 3);
	assert.equal((await homeLists(opA, "2026-12-02"))[0]?.id, sharedList);
	assert.deepEqual(await linkedLists(opA, privateRoot), []);

	// 跨组织账号 salesOp 不可见该共享清单
	assert.equal(
		(await listLists(salesOp)).some((l) => l.id === sharedList),
		false,
	);
	assert.equal(await listBoard(salesOp, sharedList, { q: "" }, 1), null);

	// 封禁账号不可见该共享清单且不可操作
	const bannedVisible = await withReadSnapshot({ account: bannedOp }, (c) =>
		c.query("select id from sourcing_list where id=$1", [sharedList]),
	);
	assert.equal(bannedVisible.rowCount, 0);
	await assert.rejects(
		changeList(bannedOp, {
			action: "stage",
			list: sharedList,
			person: "EMP-TECH-1",
			stage: "沟通中",
		}),
		/账号不可用/,
	);

	// 铁律验证：COE（无外部池权限）可见该共享清单，但成员严格按 person_card 过滤，绝不泄露外部候选人！
	const coeBoard = await listBoard(coe, sharedList, { q: "" }, 1);
	assert.ok(coeBoard);
	assert.equal(coeBoard.list.members, 1);
	assert.equal(coeBoard.funnel.total, 1);
	assert.equal(coeBoard.funnel.internal, 1);
	assert.equal(coeBoard.funnel.external, 0);
	assert.deepEqual(
		coeBoard.table.rows.map((r) => r.personId),
		["EMP-TECH-1"],
	);
	const coeRawMembers = await withReadSnapshot({ account: coe }, (c) =>
		c.query("select person_id from sourcing_list_member where list_id=$1", [
			sharedList,
		]),
	);
	assert.deepEqual(
		coeRawMembers.rows.map((r) => r.person_id),
		["EMP-TECH-1"],
	);
	// COE 无法对不可见的外部成员改阶段/备注/移出
	await assert.rejects(
		changeList(coe, {
			action: "stage",
			list: sharedList,
			person: "EXT-TECH-1",
			stage: "沟通中",
		}),
		/找不到这位清单成员/,
	);
	await assert.rejects(
		changeList(coe, {
			action: "note",
			list: sharedList,
			person: "EXT-TECH-1",
			note: "越权备注",
		}),
		/找不到这位清单成员/,
	);
	await assert.rejects(
		changeList(coe, {
			action: "remove",
			list: sharedList,
			person: "EXT-TECH-1",
		}),
		/找不到这位清单成员/,
	);

	// 在职员工也可以正常推进岗位阶段，协作者 COE 可以推进自己可见的在职员工
	await changeList(coe, {
		action: "stage",
		list: sharedList,
		person: "EMP-TECH-1",
		stage: "已转化",
	});
	// 协作者 opA 可以推进外部候选人阶段、写备注、加人、移出可见成员
	await changeList(opA, {
		action: "stage",
		list: sharedList,
		person: "EXT-TECH-1",
		stage: "面试中",
	});
	await changeList(opA, {
		action: "stage",
		list: sharedList,
		person: "EXT-PUB-1",
		stage: "沟通中",
	});
	await changeList(opA, {
		action: "note",
		list: sharedList,
		person: "EXT-TECH-1",
		note: "本周四终面",
	});

	// 协作者绝不可编辑清单元数据、改状态、改关联或删除清单
	await assert.rejects(
		changeList(opA, {
			action: "edit",
			list: sharedList,
			name: "篡改标题",
			brief: "",
			root: null,
		}),
		/找不到这份清单/,
	);
	await assert.rejects(
		changeList(opA, { action: "status", list: sharedList, status: "archived" }),
		/找不到这份清单/,
	);
	await assert.rejects(
		changeList(opA, { action: "link", list: sharedList, root: null }),
		/找不到这份清单/,
	);
	await assert.rejects(
		changeList(opA, { action: "delete", list: sharedList }),
		/找不到这份清单/,
	);

	// 协作者 personLists 展示共享清单成员归属，但绝不泄露创建人私有搜索链匹配
	const creatorPersonLists = await personLists(techOp, "EMP-TECH-1");
	assert.equal(creatorPersonLists.members.length, 1);
	assert.equal(creatorPersonLists.members[0]?.stage, "已转化");
	assert.equal(creatorPersonLists.matches.length, 1);

	const collabPersonLists = await personLists(opA, "EMP-TECH-1");
	assert.equal(collabPersonLists.members.length, 1);
	assert.equal(collabPersonLists.members[0]?.isOwner, false);
	assert.equal(collabPersonLists.members[0]?.visibility, "org");
	assert.equal(collabPersonLists.members[0]?.stage, "已转化");
	assert.deepEqual(collabPersonLists.matches, []);

	// 校验阶段统计与按阶段筛选
	const opABoard = await listBoard(
		opA,
		sharedList,
		{ q: "", today: "2026-12-02" },
		1,
	);
	assert.ok(opABoard);
	assert.equal(opABoard.list.inProgress, 2); // 沟通中(1) + 面试中(1)
	assert.equal(opABoard.list.converted, 1); // 已转化(1)
	assert.equal(opABoard.list.dueFollow, 1); // EXT-TECH-1 follow <= 2026-12-02
	assert.deepEqual(opABoard.funnel.stageCounts, {
		待评估: 0,
		待联系: 0,
		沟通中: 1,
		面试中: 1,
		已转化: 1,
		暂缓: 0,
	});
	const interviewOnly = await listBoard(
		opA,
		sharedList,
		{ q: "", stage: "面试中" },
		1,
	);
	assert.deepEqual(
		interviewOnly?.table.rows.map((r) => [
			r.personId,
			r.stage,
			r.ownerId,
			r.ownerName,
		]),
		[["EXT-TECH-1", "面试中", opB, "招聘顾问B"]],
	);

	// 清单导出包含「推进阶段」和「跟进人」列
	const exportRows = await listExportRows(opA, sharedList, { q: "" });
	assert.equal(exportRows.length, 3);
	const wb = await exportWorkbook(
		exportRows.map((r, i) => ({ ...r, rank: i + 1, evidence: [] })),
		[],
		false,
	);
	const sheets = await readExcelFile(Buffer.from(await wb.arrayBuffer()));
	const header = sheets[0]?.data[0] ?? [];
	assert.ok(header.includes("推进阶段"));
	assert.ok(header.includes("跟进人"));
	const extTechRow = sheets[0]?.data.find((row) => row[2] === "外部研发一");
	assert.equal(extTechRow?.[header.indexOf("推进阶段")], "面试中");
	assert.equal(extTechRow?.[header.indexOf("跟进人")], "招聘顾问B");

	// 创建人编辑标题时不传 visibility/orgPath，保持原共享设置不变
	await changeList(techOp, {
		action: "edit",
		list: sharedList,
		name: "研发架构师重点寻访（更新）",
		brief: "Q4 核心架构师岗位",
		root: privateRoot,
	});
	assert.equal(
		(await listLists(opA)).find((l) => l.id === sharedList)?.visibility,
		"org",
	);

	// 归档后协作者不可改阶段/加人/备注/移出，恢复后恢复协作
	await changeList(techOp, {
		action: "status",
		list: sharedList,
		status: "archived",
	});
	await assert.rejects(
		changeList(opA, {
			action: "stage",
			list: sharedList,
			person: "EXT-TECH-1",
			stage: "已转化",
		}),
		/请先恢复清单/,
	);
	await changeList(techOp, {
		action: "status",
		list: sharedList,
		status: "active",
	});

	// ========== 第三部分：轻量运营与转化漏斗统计 ==========

	// 再建一份进行中私有清单（opA）包含 EXT-TECH-1（待联系）用于验证人次 vs 去重人数，
	// 再建一份已归档清单验证归档清单不计入漏斗
	const { list: list2 } = await changeList(opA, {
		action: "create",
		name: "后端专项",
		brief: "",
		root: null,
		people: ["EXT-TECH-1", "EMP-SALES-1"],
	});
	await changeList(opA, {
		action: "stage",
		list: list2,
		person: "EXT-TECH-1",
		stage: "待联系",
	});
	const { list: archivedList } = await changeList(opA, {
		action: "create",
		name: "历史已归档清单",
		brief: "",
		root: null,
		people: ["EXT-PUB-1"],
	});
	await changeList(opA, {
		action: "status",
		list: archivedList,
		status: "archived",
	});

	// 1) opA（全组织 + 外部池维护权限）：
	// 可见人员：EMP-TECH-1, EMP-SALES-1, HYBRID-SALES(员工), EXT-TECH-1(外部), EXT-PUB-1(外部) = 5 人（3 员工 + 2 外部）
	// 共享清单(EMP-TECH-1 已转化, EXT-TECH-1 面试中, EXT-PUB-1 沟通中) + list2(EXT-TECH-1 待联系, EMP-SALES-1 待评估)
	const opAOverview = await operationsOverview(opA, "2026-12-02");
	assert.equal(opAOverview.coverage.totalPeople, 5);
	assert.equal(opAOverview.coverage.employees, 3);
	assert.equal(opAOverview.coverage.externalPeople, 2);
	assert.deepEqual(opAOverview.coverage.byRecruitment, {
		猎头推荐: 1,
		未标注: 1,
	});
	assert.equal(opAOverview.coverage.withInterviews, 2);
	assert.equal(opAOverview.coverage.withEvaluations, 1);
	assert.equal(opAOverview.outreach.assignedOwners, 1); // EXT-TECH-1 -> opB
	assert.equal(opAOverview.outreach.contacted, 1); // EXT-TECH-1
	assert.equal(opAOverview.outreach.dueFollow, 1); // EXT-TECH-1 follow 2026-12-01 <= 2026-12-02
	assert.deepEqual(opAOverview.outreach.byIntent, {
		开放可聊: 1,
		未触达: 1,
	});
	assert.equal(opAOverview.funnel.activeLists, 2);
	assert.equal(opAOverview.funnel.totalMemberships, 5);
	assert.equal(opAOverview.funnel.totalUniquePeople, 4); // EXT-TECH-1 在两份清单中去重
	assert.deepEqual(opAOverview.funnel.membershipsByStage, {
		待评估: 1,
		待联系: 1,
		沟通中: 1,
		面试中: 1,
		已转化: 1,
		暂缓: 0,
	});
	assert.deepEqual(opAOverview.funnel.uniquePeopleByStage, {
		待评估: 1,
		待联系: 1,
		沟通中: 1,
		面试中: 1,
		已转化: 1,
		暂缓: 0,
	});

	// 2) techOp（受限组织 TECH_ORG + 外部池维护权限）：
	// 可见人员：EMP-TECH-1(员工), EXT-TECH-1(外部), EXT-PUB-1(外部), HYBRID-SALES(在 techOp 视角无可见雇佣关系 -> 外部!) = 4 人（1 员工 + 3 外部）
	// 仅可见 sharedList（1 份进行中清单，3 人）
	const techOverview = await operationsOverview(techOp, "2026-12-02");
	assert.equal(techOverview.coverage.totalPeople, 4);
	assert.equal(techOverview.coverage.employees, 1);
	assert.equal(techOverview.coverage.externalPeople, 3);
	assert.deepEqual(techOverview.coverage.byRecruitment, {
		内推: 1,
		未标注: 1,
		猎头推荐: 1,
	});
	assert.equal(techOverview.coverage.withInterviews, 2);
	assert.equal(techOverview.coverage.withEvaluations, 1);
	assert.equal(techOverview.outreach.assignedOwners, 2); // EXT-TECH-1(opB) + HYBRID-SALES(techOp)
	assert.equal(techOverview.outreach.contacted, 1);
	assert.equal(techOverview.outreach.dueFollow, 1);
	assert.equal(techOverview.funnel.activeLists, 1);
	assert.equal(techOverview.funnel.totalMemberships, 3);
	assert.equal(techOverview.funnel.totalUniquePeople, 3);

	// 3) coe（全组织 + 关闭外部池）：
	// 可见人员：仅 3 名在职员工，外部/面试/触达均为 0；漏斗只统计共享清单中可见的 1 名在职员工
	const coeOverview = await operationsOverview(coe, "2026-12-02");
	assert.deepEqual(coeOverview, {
		coverage: {
			totalPeople: 3,
			employees: 3,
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
		funnel: {
			activeLists: 1,
			totalMemberships: 1,
			totalUniquePeople: 1,
			membershipsByStage: {
				待评估: 0,
				待联系: 0,
				沟通中: 0,
				面试中: 0,
				已转化: 1,
				暂缓: 0,
			},
			uniquePeopleByStage: {
				待评估: 0,
				待联系: 0,
				沟通中: 0,
				面试中: 0,
				已转化: 1,
				暂缓: 0,
			},
		},
	});
});
