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
const { personData, personDetail, peoplePage } = await import("#/server/data");
const { deriveStandard } = await import("#/corpus/derive-standard");
const { search } = await import("#/search/search");
const { changePersonOwner, ownerCandidatesFor, poolAssigneesFor } =
	await import("#/server/person-owners");
const { addTouch } = await import("#/server/person-touches");
const { followUps } = await import("#/server/follow-ups");
const {
	changeList,
	homeLists,
	linkedLists,
	listBoard,
	listExportRows,
	listLists,
	personLists,
} = await import("#/server/sourcing-lists");
const { ensureDefaultPool, poolBoard, poolTodos } = await import(
	"#/server/talent-pools"
);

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

test("团队协作工作台：负责人防撞单、组织共享清单与数据覆盖", async () => {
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

	// 研发组织池与默认公共池。
	const techPool = "pool-tech-only";
	await pool.query(
		"insert into talent_pool(id,name,visibility,org_path,created_by) values($1,'研发专属池','org',$2,$3)",
		[techPool, TECH_ORG, admin],
	);

	// 内部员工、外部候选人与两种身份重合的人员。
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
			segments: [
				{ title: "大客户经理", months: 18 },
				{ kind: "external", unemployed: true, title: "待业", months: 1 },
			],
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

	// 初始状态：未认领
	const beforeOpA = await personData({ account: opA }, "EXT-TECH-1");
	assert.deepEqual(beforeOpA?.owner, {
		id: null,
		name: "",
		activeProtection: false,
		claim: "direct",
		canTransfer: false,
		canRelease: false,
	});
	const beforeAdmin = await personDetail({ account: admin }, "EXT-TECH-1");
	assert.deepEqual(beforeAdmin?.owner, {
		id: null,
		name: "",
		activeProtection: false,
		claim: "direct",
		canTransfer: true,
		canRelease: false,
	});
	const beforeReader = await personData({ account: readerOnly }, "EXT-TECH-1");
	assert.deepEqual(beforeReader?.owner, {
		id: null,
		name: "",
		activeProtection: false,
		claim: null,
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
		activeProtection: true,
		claim: null,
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
		activeProtection: true,
		claim: "confirm",
		canTransfer: false,
		canRelease: false,
	});

	// 普通维护者认领冲突拒绝，并提示当前负责人姓名
	await assert.rejects(
		changePersonOwner(opB, { action: "claim", personId: "EXT-TECH-1" }),
		/招聘顾问A.*保护期.*确认沟通后再接管/,
	);

	const techPerson = "EXT-TECH-1";
	const ids = [techPerson, "EXT-PUB-1"];
	assert.deepEqual(
		await changePersonOwner(opB, {
			action: "assign",
			people: ids,
			toUserId: opB,
		}),
		{ updated: 1, skipped: 1 },
	);
	assert.deepEqual(
		await changePersonOwner(opB, {
			action: "assign",
			people: ids,
			toUserId: null,
		}),
		{ updated: 1, skipped: 1 },
	);
	await changePersonOwner(opB, {
		action: "claim",
		personId: techPerson,
		confirmTakeover: true,
	});
	assert.equal(
		(await personDetail({ account: opB }, techPerson))?.owner.id,
		opB,
	);
	await pool.query(
		"update person_touch set touched_at=current_date-30, next_follow_up_at=null where person_id=$1",
		[techPerson],
	);
	await pool.query(
		"update person_owner set assigned_at=current_date-14 where person_id=$1",
		[techPerson],
	);
	await assert.rejects(
		changePersonOwner(opA, { action: "claim", personId: techPerson }),
		/保护期/,
	);
	await pool.query(
		"update person_owner set assigned_at=current_date-15 where person_id=$1",
		[techPerson],
	);
	await changePersonOwner(opA, { action: "claim", personId: techPerson });
	await pool.query("update auth_user set banned=true where id=$1", [opA]);
	await changePersonOwner(opB, { action: "claim", personId: techPerson });
	await pool.query("update auth_user set banned=false where id=$1", [opA]);
	const pubCandidates = await ownerCandidatesFor(techOp, "EXT-PUB-1");
	assert.ok(pubCandidates.some((p) => p.id === opA));
	assert.ok(!pubCandidates.some((p) => p.id === salesOp));
	await changePersonOwner(techOp, {
		action: "claim",
		personId: "EXT-TECH-1",
		confirmTakeover: true,
	});
	await pool.query("update account_scope set org_path=$2 where user_id=$1", [
		techOp,
		SALES_ORG,
	]);
	assert.equal(
		(await personDetail({ account: opB }, "EXT-TECH-1"))?.owner
			.activeProtection,
		false,
	);
	const afterScopeChange = await poolBoard(opB, {
		pool: techPool,
		tab: "members",
		page: 1,
	});
	assert.equal(afterScopeChange.list.tab, "members");
	assert.equal(
		afterScopeChange.list.table.rows.find((p) => p.personId === techPerson)
			?.ownerProtected,
		false,
	);
	await changePersonOwner(opB, { action: "claim", personId: "EXT-TECH-1" });
	await pool.query(
		"update auth_user set external_pool_access='read' where id=$1",
		[opB],
	);
	assert.equal(
		(await personDetail({ account: opA }, techPerson))?.owner.claim,
		"direct",
	);
	await pool.query(
		"update auth_user set external_pool_access='operate' where id=$1",
		[opB],
	);
	await pool.query("update account_scope set org_path=$2 where user_id=$1", [
		techOp,
		TECH_ORG,
	]);
	// 约定的回访日当天仍保护原跟进人。
	await pool.query(
		"update person_owner set assigned_at=current_date-30 where person_id=$1",
		[techPerson],
	);
	await pool.query(
		"update person_touch set next_follow_up_at=current_date where person_id=$1 and author_id=$2",
		[techPerson, opB],
	);
	await assert.rejects(
		changePersonOwner(opA, { action: "claim", personId: techPerson }),
		/保护期/,
	);
	await pool.query(
		"update person_touch set touched_at=case when author_id=$2 then date '2026-11-25' else date '2026-11-20' end, next_follow_up_at='2026-12-01' where person_id=$1",
		[techPerson, opB],
	);

	const techScope = await poolBoard(techOp, {
		pool: techPool,
		tab: "members",
		page: 1,
		today: "2026-12-02",
	});
	// 人才池只回答池里有谁：没有个人待办计数，也没有概览胶囊的汇总
	assert.deepEqual(Object.keys(techScope).sort(), [
		"counts",
		"list",
		"owners",
		"pools",
		"q",
		"selected",
	]);
	assert.deepEqual(Object.keys(techScope.counts).sort(), [
		"pendingImports",
		"totalMembers",
	]);
	assert.deepEqual(techScope.owners, [
		{ id: opB, name: "招聘顾问B", count: 1 },
	]);
	// 管理员也只能把目标人可联系的候选人分配给他。
	assert.deepEqual(
		await changePersonOwner(admin, {
			action: "assign",
			people: ids,
			toUserId: salesOp,
		}),
		{ updated: 1, skipped: 1 },
	);
	await assert.rejects(
		changePersonOwner(opA, {
			action: "assign",
			people: ids,
			toUserId: readerOnly,
		}),
		/目标账号/,
	);
	await assert.rejects(
		changePersonOwner(readerOnly, {
			action: "assign",
			people: ids,
			toUserId: null,
		}),
		/维护权限/,
	);
	assert.deepEqual(
		await changePersonOwner(admin, {
			action: "assign",
			people: ["EXT-PUB-1"],
			toUserId: null,
		}),
		{ updated: 1, skipped: 0 },
	);
	// 管理员可强制接管
	const takenByAdmin = await changePersonOwner(admin, {
		action: "claim",
		personId: "EXT-TECH-1",
	});
	assert.deepEqual(takenByAdmin, { updated: 1, skipped: 0 });
	assert.equal(
		(await personDetail({ account: admin }, techPerson))?.owner.id,
		admin,
	);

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
		activeProtection: false,
		claim: null,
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
		minePool.list.table.rows.map((r) => [
			r.personId,
			r.ownerId,
			r.ownerName,
			r.ownerProtected,
		]),
		[["EXT-TECH-1", opA, "招聘顾问A", true]],
	);
	// 池批量分配候选人包含当前 0 归属的同组织维护同事（opB），排除跨组织与只读账号
	const techPoolAssignees = await poolAssigneesFor(opA, techPool);
	const assigneeIds = new Set(techPoolAssignees.map((u) => u.id));
	assert.equal(assigneeIds.has(opA), true);
	assert.equal(assigneeIds.has(opB), true);
	assert.equal(assigneeIds.has(techOp), true);
	assert.equal(assigneeIds.has(admin), true);
	assert.equal(assigneeIds.has(salesOp), false);
	assert.equal(assigneeIds.has(readerOnly), false);
	assert.equal(assigneeIds.has(coe), false);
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
	assert.deepEqual(minePool.owners, [{ id: opA, name: "招聘顾问A", count: 1 }]);
	// 首页待跟进与「我的跟进」的待我跟进同一口径，人数和列出的人一致
	async function expectDue(id: string, n: number) {
		const b = await followUps(id, { today: "2026-12-02", page: 1 });
		assert.deepEqual(
			[
				b.table.total,
				b.counts.due,
				(await poolTodos(id, "2026-12-02"))?.follow,
			],
			[n, n, n],
		);
	}
	await expectDue(opA, 1);
	await expectDue(opB, 0);
	// 转交后，首页、侧栏和列表同步转给新负责人。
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
	await expectDue(opA, 0);
	await expectDue(opB, 0);
	await expectDue(techOp, 1);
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
	await expectDue(opB, 1);
	await changePersonOwner(opB, { action: "claim", personId: "EXT-TECH-1" });
	assert.equal(
		(await personData({ account: opB }, "EXT-TECH-1"))?.owner.id,
		opB,
	);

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

	const outcome = await search(
		{
			query: {
				conditions: [
					{
						id: "external",
						label: "外部候选人",
						mode: "must",
						from: "person",
						where: "p.talent_type = :type",
						params: { type: "外部候选人" },
					},
				],
			},
		},
		privateRoot,
	);
	const searched = outcome.results.find(
		(r) => r.person.personId === "EXT-TECH-1",
	)?.person;
	assert.deepEqual(
		[searched?.ownerId, searched?.ownerName, searched?.ownerProtected],
		[opB, "招聘顾问B", true],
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
	assert.deepEqual(opAShared.criteriaLabels, ["高职级"]);
	assert.ok(!("spec" in opAShared));
	assert.equal(opAShared.turn, null);
	assert.equal(opAShared.title, "");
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
			stage: "跟进中",
		}),
		/账号不可用/,
	);

	// 关闭外池的账号只能读取共享清单内可见的员工。
	const coeBoard = await listBoard(coe, sharedList, { q: "" }, 1);
	assert.ok(coeBoard);
	assert.equal(coeBoard.list.members, 1);
	assert.equal(coeBoard.externalMembers, 0);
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
			stage: "跟进中",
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
		/仅清单创建人或管理员/,
	);

	for (const edit of [
		{ action: "add", people: ["EXT-PUB-1"] },
		{ action: "stage", person: "EXT-PUB-1", stage: "跟进中" },
		{ action: "note", person: "EXT-PUB-1", note: "备注" },
	] as const)
		await assert.rejects(
			changeList(
				readerOnly,
				edit.action === "add"
					? { ...edit, list: sharedList, people: [...edit.people] }
					: { ...edit, list: sharedList },
			),
			/只读/,
		);
	await assert.rejects(
		changeList(opA, {
			action: "remove",
			list: sharedList,
			person: "EMP-TECH-1",
		}),
		/仅清单创建人或管理员/,
	);
	await changeList(admin, {
		action: "remove",
		list: sharedList,
		person: "EXT-PUB-1",
	});
	await changeList(opA, {
		action: "add",
		list: sharedList,
		people: ["EXT-PUB-1"],
	});
	// 在职员工也可以正常推进岗位阶段，协作者 COE 可以推进自己可见的在职员工
	await changeList(coe, {
		action: "stage",
		list: sharedList,
		person: "EMP-TECH-1",
		stage: "已推进",
	});
	// 协作者 opA 可以推进外部候选人阶段、写备注、加入可见成员
	await changeList(opA, {
		action: "stage",
		list: sharedList,
		person: "EXT-TECH-1",
		stage: "已推进",
	});
	await changeList(opA, {
		action: "stage",
		list: sharedList,
		person: "EXT-PUB-1",
		stage: "跟进中",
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
	assert.equal(creatorPersonLists.members[0]?.stage, "已推进");
	assert.equal(creatorPersonLists.members[0]?.canRemove, true);
	assert.equal(creatorPersonLists.matches.length, 1);

	const collabPersonLists = await personLists(opA, "EMP-TECH-1");
	assert.equal(collabPersonLists.members.length, 1);
	assert.equal(collabPersonLists.members[0]?.canRemove, false);
	assert.equal(collabPersonLists.members[0]?.visibility, "org");
	assert.equal(collabPersonLists.members[0]?.stage, "已推进");
	assert.deepEqual(collabPersonLists.matches, []);

	// 校验阶段统计与按阶段筛选
	const opABoard = await listBoard(
		opA,
		sharedList,
		{ q: "", today: "2026-12-02" },
		1,
	);
	assert.ok(opABoard);
	assert.equal(
		opABoard.table.rows.find((r) => r.personId === "EXT-TECH-1")?.updatedByName,
		"招聘顾问A",
	);
	assert.equal(
		opABoard.table.rows.find((r) => r.personId === "EMP-TECH-1")?.updatedByName,
		"内部COE",
	);
	assert.equal(opABoard.list.pending, 0);
	assert.equal(opABoard.list.inProgress, 1);
	assert.equal(opABoard.list.advanced, 2);
	assert.equal(opABoard.list.dueFollow, 1); // EXT-TECH-1 follow <= 2026-12-02
	assert.deepEqual(opABoard.owners, [{ id: opB, name: "招聘顾问B", count: 1 }]);
	const ownedByOpB = await listBoard(
		opA,
		sharedList,
		{ q: "", owner: opB, today: "2026-12-02" },
		1,
	);
	assert.deepEqual(
		ownedByOpB?.table.rows.map((r) => [r.personId, r.ownerProtected]),
		[["EXT-TECH-1", true]],
	);
	const unassignedInList = await listBoard(
		opA,
		sharedList,
		{ q: "", owner: "unassigned", today: "2026-12-02" },
		1,
	);
	assert.deepEqual(
		unassignedInList?.table.rows.map((r) => r.personId),
		["EXT-PUB-1"],
	);
	const interviewOnly = await listBoard(
		opA,
		sharedList,
		{ q: "", stage: "已推进" },
		1,
	);
	assert.deepEqual(
		interviewOnly?.table.rows
			.filter((r) => r.talentType === "外部候选人")
			.map((r) => [r.personId, r.stage, r.ownerId, r.ownerName]),
		[["EXT-TECH-1", "已推进", opB, "招聘顾问B"]],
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
	assert.equal(extTechRow?.[header.indexOf("推进阶段")], "已推进");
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
			stage: "已推进",
		}),
		/请先恢复清单/,
	);
	await changeList(techOp, {
		action: "status",
		list: sharedList,
		status: "active",
	});

	const { version } = await deriveStandard(pool);
	await pool.query(
		"update experience set derived_identity=$1 where person_id in ('EMP-TECH-1','EXT-TECH-1')",
		[version],
	);
	// 业务覆盖人人可见；解析进度只在管理员读取时给出，范围同样按账号可见的经历
	const coverage = {
		totalPeople: 5,
		employees: 3,
		externalPeople: 2,
		byRecruitment: { 猎头推荐: 1, 未标注: 1 },
		withInterviews: 2,
		withEvaluations: 1,
		missingEvaluations: 1,
	};
	assert.deepEqual((await peoplePage({ account: opA }, "", 1)).overview, {
		...coverage,
		parsing: null,
	});
	assert.deepEqual((await peoplePage({ account: opA }, "", 1, true)).overview, {
		...coverage,
		parsing: { total: 6, parsed: 2, pending: 4 },
	});
	assert.deepEqual((await peoplePage({ account: coe }, "", 1)).overview, {
		totalPeople: 3,
		employees: 3,
		externalPeople: 0,
		byRecruitment: {},
		withInterviews: 0,
		withEvaluations: 0,
		missingEvaluations: 0,
		parsing: null,
	});
	assert.deepEqual(
		(await peoplePage({ account: coe }, "", 1, true)).overview.parsing,
		{ total: 3, parsed: 1, pending: 2 },
	);
	const { list: own } = await changeList(opA, {
		action: "create",
		name: "本人短名单",
		brief: "",
		root: null,
		people: [],
	});
	await changeList(techOp, {
		action: "note",
		list: sharedList,
		person: "EMP-TECH-1",
		note: "更新评审",
	});
	assert.equal((await homeLists(opA))[0]?.id, own);
	assert.deepEqual(
		(await listLists(opA)).find((l) => l.id === own)?.criteriaLabels,
		[],
	);
	await pool.query(
		`with people as (
  insert into person(person_id,name) select 'BOARD-'||i,'合成成员'||i from generate_series(1,201) i returning person_id
 ), members as (insert into pool_member(pool_id,person_id,added_by,contacts) select $1,person_id,$2,'{}' from people)
 insert into sourcing_list_member(list_id,person_id) select $3,person_id from people`,
		[DEFAULT_POOL_ID, opA, own],
	);
	const fullBoard = await listBoard(opA, own, { q: "" }, 1, true);
	assert.ok(fullBoard);
	assert.deepEqual(
		[
			fullBoard.table.total,
			fullBoard.table.rows.length,
			fullBoard.boardLimit,
			fullBoard.boardTruncated,
		],
		[201, 200, 200, true],
	);
	assert.equal(
		(await listBoard(opA, sharedList, { q: "" }, 1, true))?.boardTruncated,
		false,
	);
});

test("我的跟进：维护权限、两个视图的口径、筛选与进行中清单联查", async () => {
	const opX = await account("follow-op-x", [ORG]);
	const opY = await account("follow-op-y", [ORG]);
	const reader = await account("follow-reader", [ORG]);
	const internal = await account("follow-internal", [ORG]);
	const banned = await account("follow-banned", [ORG]);
	await pool.query(
		"update auth_user set external_pool_access='read' where id=$1",
		[reader],
	);
	await pool.query(
		"update auth_user set external_pool_access='none' where id=$1",
		[internal],
	);
	await pool.query("update auth_user set banned=true where id=$1", [banned]);
	for (const [personId, name] of [
		["FU-DUE", "跟进甲"],
		["FU-LATER", "跟进乙"],
		["FU-AUTHOR", "跟进丙"],
		["FU-OTHER", "跟进丁"],
		["FU-QUIET", "跟进戊"],
	] as const)
		await addExternalCandidate({
			personId,
			name,
			poolId: DEFAULT_POOL_ID,
			addedBy: opX,
		});
	const day = "2026-12-02";
	await addTouch(opX, "FU-DUE", {
		touched: "2026-11-25",
		intent: "积极看机会",
		nextFollowUp: "2026-12-01",
		notes: "约了周三电话",
	});
	await addTouch(opX, "FU-LATER", {
		touched: "2026-11-28",
		intent: "开放可聊",
		nextFollowUp: "2026-12-20",
		notes: "",
	});
	// 释放归属后，最近一条记录的作者仍承接到期的待办，但不算「我负责的」
	await addTouch(opX, "FU-AUTHOR", {
		touched: "2026-11-30",
		nextFollowUp: day,
		notes: "",
	});
	await changePersonOwner(opX, { action: "release", personId: "FU-AUTHOR" });
	await addTouch(opY, "FU-OTHER", {
		touched: "2026-11-20",
		nextFollowUp: "2026-11-30",
		notes: "",
	});
	await changePersonOwner(opX, { action: "claim", personId: "FU-QUIET" });

	for (const denied of [reader, internal, banned])
		await assert.rejects(followUps(denied, { page: 1 }), /维护权限/);

	const due = await followUps(opX, { today: day, page: 1 });
	assert.deepEqual(due.counts, { due: 2, owned: 3 });
	assert.equal((await poolTodos(opX, day))?.follow, due.counts.due);
	assert.deepEqual(
		due.table.rows.map((r) => [r.personId, r.nextFollowUpAt]),
		[
			["FU-DUE", "2026-12-01"],
			["FU-AUTHOR", day],
		],
	);
	assert.equal(due.table.rows[0]?.latestNotes, "约了周三电话");
	assert.deepEqual((await followUps(opY, { today: day, page: 1 })).counts, {
		due: 1,
		owned: 1,
	});

	const owned = await followUps(opX, { view: "owned", today: day, page: 1 });
	assert.deepEqual(
		owned.table.rows.map((r) => r.personId),
		["FU-DUE", "FU-LATER", "FU-QUIET"],
	);
	assert.deepEqual(
		(
			await followUps(opX, {
				view: "owned",
				sort: "recent",
				today: day,
				page: 1,
			})
		).table.rows.map((r) => r.personId),
		["FU-LATER", "FU-DUE", "FU-QUIET"],
	);

	// 搜索、求职意向在两个视图都可用；跟进日期只在「我负责的」生效
	const ids = async (
		query: Omit<Parameters<typeof followUps>[1], "page" | "today">,
	) =>
		(await followUps(opX, { today: day, page: 1, ...query })).table.rows.map(
			(r) => r.personId,
		);
	assert.deepEqual(await ids({ q: "周三" }), ["FU-DUE"]);
	assert.deepEqual(await ids({ q: "跟进丙" }), ["FU-AUTHOR"]);
	assert.deepEqual(await ids({ view: "owned", intent: "开放可聊" }), [
		"FU-LATER",
	]);
	assert.deepEqual(await ids({ view: "owned", follow: "unset" }), ["FU-QUIET"]);
	assert.deepEqual(await ids({ view: "owned", follow: "week" }), []);
	assert.deepEqual(await ids({ follow: "unset" }), ["FU-DUE", "FU-AUTHOR"]);

	// 进行中且看得到的清单才列出：归档的、同事私有的都不列
	const { list: mine } = await changeList(opX, {
		action: "create",
		name: "跟进合成清单",
		brief: "",
		root: null,
		people: ["FU-DUE", "FU-LATER"],
	});
	await changeList(opX, {
		action: "stage",
		list: mine,
		person: "FU-DUE",
		stage: "跟进中",
	});
	const { list: archived } = await changeList(opX, {
		action: "create",
		name: "已归档合成清单",
		brief: "",
		root: null,
		people: ["FU-DUE"],
	});
	await changeList(opX, {
		action: "status",
		list: archived,
		status: "archived",
	});
	await changeList(opY, {
		action: "create",
		name: "同事私有清单",
		brief: "",
		root: null,
		people: ["FU-DUE"],
	});
	const { list: shared } = await changeList(opY, {
		action: "create",
		name: "同事共享清单",
		brief: "",
		root: null,
		visibility: "org",
		orgPath: ORG,
		people: ["FU-LATER"],
	});
	const withLists = await followUps(opX, {
		view: "owned",
		today: day,
		page: 1,
	});
	const listsOf = (personId: string) =>
		withLists.table.rows
			.find((r) => r.personId === personId)
			?.lists.toSorted((a, b) => a.id.localeCompare(b.id));
	assert.deepEqual(listsOf("FU-DUE"), [
		{ id: mine, name: "跟进合成清单", stage: "跟进中" },
	]);
	assert.deepEqual(
		listsOf("FU-LATER"),
		[
			{ id: mine, name: "跟进合成清单", stage: "待评估" },
			{ id: shared, name: "同事共享清单", stage: "待评估" },
		].toSorted((a, b) => a.id.localeCompare(b.id)),
	);
	assert.deepEqual(listsOf("FU-QUIET"), []);
});

test("登记联系时接管：保护期外直接接管，保护期内须确认，管理员不受限", async () => {
	const admin = await account("takeover-admin", [ORG]);
	const opX = await account("takeover-op-x", [ORG]);
	const opY = await account("takeover-op-y", [ORG]);
	const reader = await account("takeover-reader", [ORG]);
	await pool.query("update auth_user set role='admin' where id=$1", [admin]);
	await pool.query("update auth_user set name='顾问乙' where id=$1", [opY]);
	await pool.query(
		"update auth_user set external_pool_access='read' where id=$1",
		[reader],
	);
	await addExternalCandidate({
		personId: "TK-1",
		name: "接管候选人",
		poolId: DEFAULT_POOL_ID,
		addedBy: opX,
	});
	const touch = { touched: null, notes: "合成沟通" };
	const ownerOf = async () =>
		(await personDetail({ account: admin }, "TK-1"))?.owner.id;
	const touches = async () =>
		(
			await pool.query<{ n: number }>(
				"select count(*)::int as n from person_touch where person_id='TK-1'",
			)
		).rows[0]?.n;

	await addTouch(opY, "TK-1", touch);
	assert.equal(await ownerOf(), opY);
	// 不选接管：照常记一条，跟进人不变
	await addTouch(opX, "TK-1", touch);
	assert.equal(await ownerOf(), opY);
	assert.equal(await touches(), 2);
	// 保护期内未确认：整条登记被拒绝，联系记录也不写
	await assert.rejects(
		addTouch(opX, "TK-1", touch, "direct"),
		/顾问乙 正处于近期跟进保护期，请确认沟通后再接管/,
	);
	assert.equal(await touches(), 2);
	await addTouch(opX, "TK-1", touch, "confirm");
	assert.equal(await ownerOf(), opX);
	assert.equal(await touches(), 3);

	// 已过保护期：直接接管并刷新分配时间
	await pool.query(
		"update person_touch set touched_at=current_date-30, next_follow_up_at=null where person_id='TK-1'",
	);
	await pool.query(
		"update person_owner set assigned_at=current_date-30 where person_id='TK-1'",
	);
	assert.equal(
		(await personDetail({ account: opY }, "TK-1"))?.owner.activeProtection,
		false,
	);
	await addTouch(opY, "TK-1", touch, "direct");
	assert.equal(await ownerOf(), opY);
	const {
		rows: [assigned],
	} = await pool.query<{ today: boolean }>(
		"select assigned_at::date = current_date as today from person_owner where person_id='TK-1'",
	);
	assert.equal(assigned?.today, true);

	// 管理员在保护期内也可直接接管；本人已负责时选接管不改变什么
	await addTouch(admin, "TK-1", touch, "direct");
	assert.equal(await ownerOf(), admin);
	await addTouch(admin, "TK-1", touch, "confirm");
	assert.equal(await ownerOf(), admin);
	await assert.rejects(addTouch(reader, "TK-1", touch, "direct"), /维护权限/);
});
