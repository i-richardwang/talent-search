import assert from "node:assert/strict";
import { after, test } from "node:test";
import { roleLine } from "#/kernel/person-status";
import { type ProfileRange, PUBLIC_RANGE } from "#/kernel/visibility";
import type { SourcingCommand } from "#/kernel/workspace-ops";
import { person as personCondition } from "./conditions";
import {
	account,
	addExternalCandidate,
	ORG,
	personLists,
	seed,
	setup,
} from "./fixture";
import { listing } from "./listing";

const stop = await setup();
after(stop);

const { pool } = await import("#/platform/db");
const { withReadSnapshot } = await import("#/platform/db/snapshot");
const { personDetail, peoplePage } = await import("#/capabilities/people/data");
const { search } = listing(await import("#/capabilities/search/search"));
const { ownerCandidatesFor, assigneesFor } = await import(
	"#/capabilities/pool/person-owners"
);
const { assertTouchable } = await import("#/capabilities/pool/person-touches");
const { followUps } = await import("#/capabilities/pool/follow-ups");
const { homeLists, linkedLists, listBoard, listLists } = await import(
	"#/capabilities/sourcing/lists"
);
const { addTouch, changeList, changePersonOwner } = await import(
	"./seed-helpers"
);
const { candidateBoard, candidateTodos } = await import(
	"#/capabilities/pool/candidates"
);

const TECH_ORG = `${ORG}>研发部`;
const SALES_ORG = `${ORG}>销售部`;
const TECH_RANGE: ProfileRange = { visibility: "org", orgPath: TECH_ORG };

test("团队协作工作台：负责人防撞单、组织共享清单与数据覆盖", async () => {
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
			personId: "HYBRID-SALES",
			name: "双重身份丙",
			org: SALES_ORG,
			curLevel: "P6",
			segments: [{ title: "销售顾问", months: 12 }],
		},
	]);

	const techSource = await addExternalCandidate({
		personId: "EXT-TECH-1",
		name: "外部研发一",
		range: TECH_RANGE,
		addedBy: techOp,
		recruitment: "猎头推荐",
	});
	const publicSource = await addExternalCandidate({
		personId: "EXT-PUB-1",
		name: "外部公共二",
		range: PUBLIC_RANGE,
		addedBy: opA,
		recruitment: "",
	});
	await addExternalCandidate({
		personId: "HYBRID-SALES",
		name: "双重身份丙",
		range: PUBLIC_RANGE,
		addedBy: techOp,
		recruitment: "内推",
	});

	const {
		rows: [procWithEval],
	} = await pool.query<{ id: number }>(
		`insert into interview_process(source_id,person_id,external_id,recruitment,job_title,outcome,overall_score)
		 values($1,'EXT-TECH-1','proc-1','社招','资深研发','通过未入职','4.5') returning id`,
		[techSource],
	);
	assert.ok(procWithEval);
	await pool.query(
		`insert into interview_round(process_id,person_id,round_no,round_name,result,comment)
		 values($1,'EXT-TECH-1',1,'技术一面','通过','系统设计扎实')`,
		[procWithEval.id],
	);
	await pool.query(
		`insert into interview_process(source_id,person_id,external_id,recruitment,job_title,outcome,evaluation_missing)
		 values($1,'EXT-PUB-1','proc-2','社招','后端研发','未面试',true)`,
		[publicSource],
	);

	const beforeOpA = await personDetail({ account: opA }, "EXT-TECH-1");
	assert.deepEqual(beforeOpA?.owner, {
		id: null,
		name: "",
		activeProtection: false,
		canClaim: true,
		canTransfer: false,
		canRelease: false,
	});
	const beforeAdmin = await personDetail({ account: admin }, "EXT-TECH-1");
	assert.deepEqual(beforeAdmin?.owner, {
		id: null,
		name: "",
		activeProtection: false,
		canClaim: true,
		canTransfer: true,
		canRelease: false,
	});
	const beforeReader = await personDetail(
		{ account: readerOnly },
		"EXT-TECH-1",
	);
	assert.deepEqual(beforeReader?.owner, {
		id: null,
		name: "",
		activeProtection: false,
		canClaim: false,
		canTransfer: false,
		canRelease: false,
	});

	await addTouch(opA, "EXT-TECH-1", {
		touched: "2026-11-20",
		intent: "流程中",
		nextFollowUp: "2026-12-01",
		notes: "初次电话沟通意向良好",
	});
	const afterFirstTouch = await personDetail({ account: opA }, "EXT-TECH-1");
	assert.deepEqual(afterFirstTouch?.owner, {
		id: opA,
		name: "招聘顾问A",
		activeProtection: true,
		canClaim: false,
		canTransfer: true,
		canRelease: true,
	});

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
		canClaim: true,
		canTransfer: false,
		canRelease: false,
	});

	await assert.rejects(
		changePersonOwner(opB, { action: "claim", personId: "EXT-TECH-1" }),
		/招聘顾问A.*保护期.*确认已和对方沟通后再接管/,
	);

	const techPerson = "EXT-TECH-1";
	const ids = [techPerson, "EXT-PUB-1"];
	assert.deepEqual(
		await changePersonOwner(opB, {
			action: "assign",
			people: ids,
			toUserId: opB,
		}),
		{ updated: 1, skipped: 1, changedIds: ["EXT-PUB-1"] },
	);
	assert.deepEqual(
		await changePersonOwner(opB, {
			action: "assign",
			people: ids,
			toUserId: null,
		}),
		{ updated: 1, skipped: 1, changedIds: ["EXT-PUB-1"] },
	);
	await changePersonOwner(opB, { action: "claim", personId: techPerson }, true);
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
	await changePersonOwner(
		techOp,
		{ action: "claim", personId: "EXT-TECH-1" },
		true,
	);
	await pool.query("update account_scope set org_path=$2 where user_id=$1", [
		techOp,
		SALES_ORG,
	]);
	assert.equal(
		(await personDetail({ account: opB }, "EXT-TECH-1"))?.owner
			.activeProtection,
		false,
	);
	const afterScopeChange = await candidateBoard(opB, {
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
		(await personDetail({ account: opA }, techPerson))?.owner.canClaim,
		true,
	);
	await pool.query(
		"update auth_user set external_pool_access='operate' where id=$1",
		[opB],
	);
	await pool.query("update account_scope set org_path=$2 where user_id=$1", [
		techOp,
		TECH_ORG,
	]);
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

	const techScope = await candidateBoard(techOp, {
		tab: "members",
		page: 1,
		today: "2026-12-02",
	});
	assert.deepEqual(techScope.owners, [{ id: opB, name: "招聘顾问B" }]);
	assert.deepEqual(
		await changePersonOwner(admin, {
			action: "assign",
			people: ids,
			toUserId: salesOp,
		}),
		{ updated: 1, skipped: 1, changedIds: ["EXT-PUB-1"] },
	);
	await assert.rejects(
		changePersonOwner(opA, {
			action: "assign",
			people: ids,
			toUserId: readerOnly,
		}),
		/对方账号不能接手/,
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
		{ updated: 1, skipped: 0, changedIds: ["EXT-PUB-1"] },
	);
	const takenByAdmin = await changePersonOwner(admin, {
		action: "claim",
		personId: "EXT-TECH-1",
	});
	assert.deepEqual(takenByAdmin, {
		updated: 1,
		skipped: 0,
		changedIds: ["EXT-TECH-1"],
	});
	assert.equal(
		(await personDetail({ account: admin }, techPerson))?.owner.id,
		admin,
	);

	const candidates = await ownerCandidatesFor(admin, "EXT-TECH-1");
	const candidateIds = new Set(candidates.map((c) => c.id));
	assert.ok(candidateIds.has(admin));
	assert.ok(candidateIds.has(opA));
	assert.ok(candidateIds.has(opB));
	assert.ok(candidateIds.has(techOp));
	assert.ok(!candidateIds.has(salesOp), "看不到这份资料的跨组织账号不得出现");
	assert.ok(!candidateIds.has(readerOnly), "只读账号不得出现");
	assert.ok(!candidateIds.has(coe), "未开通外部人才库的账号不得出现");
	assert.ok(!candidateIds.has(bannedOp), "封禁账号不得出现");

	assert.deepEqual(await ownerCandidatesFor(salesOp, "EXT-TECH-1"), []);
	assert.deepEqual(await ownerCandidatesFor(readerOnly, "EXT-TECH-1"), []);
	assert.deepEqual(await ownerCandidatesFor(coe, "EXT-TECH-1"), []);

	await assert.rejects(
		changePersonOwner(opB, {
			action: "transfer",
			personId: "EXT-TECH-1",
			toUserId: opA,
		}),
		/仅当前跟进人或管理员/,
	);

	await changePersonOwner(admin, {
		action: "transfer",
		personId: "EXT-TECH-1",
		toUserId: opA,
	});

	for (const badTarget of [salesOp, readerOnly, coe, bannedOp]) {
		await assert.rejects(
			changePersonOwner(opA, {
				action: "transfer",
				personId: "EXT-TECH-1",
				toUserId: badTarget,
			}),
		);
	}

	// 在职员工不能当外部候选人跟进：看不到他人事资料的账号也一样，且读不到任职信息。
	await assert.rejects(
		changePersonOwner(techOp, { action: "claim", personId: "HYBRID-SALES" }),
		/找不到可分配跟进人的候选人/,
	);
	await assert.rejects(
		assertTouchable(techOp, "HYBRID-SALES"),
		/找不到可登记联系的人才/,
	);
	const hybridForTech = await personDetail({ account: techOp }, "HYBRID-SALES");
	assert.deepEqual(
		[
			hybridForTech?.person.talentType,
			hybridForTech?.person.empId,
			hybridForTech?.person.curDept,
			hybridForTech?.person.curLevel,
			hybridForTech?.owner.canClaim,
		],
		["在职员工", null, "", "", false],
	);
	const hybridForSales = await personDetail(
		{ account: salesOp },
		"HYBRID-SALES",
	);
	assert.equal(hybridForSales?.person.talentType, "在职员工");
	assert.deepEqual(hybridForSales?.owner, {
		id: null,
		name: "",
		activeProtection: false,
		canClaim: false,
		canTransfer: false,
		canRelease: false,
	});

	await pool.query(
		"update employment set cur_dept='销售一部', cur_title='销售主管' where person_id='HYBRID-SALES'",
	);
	async function salesBoard(q: string) {
		const board = await candidateBoard(salesOp, {
			tab: "members",
			page: 1,
			q,
		});
		assert.ok(board.list.tab === "members");
		return board.list.table.rows;
	}
	const [hybridRow] = await salesBoard("销售主管");
	assert.ok(hybridRow);
	assert.deepEqual(
		[hybridRow.personId, hybridRow.talentType, roleLine(hybridRow)],
		["HYBRID-SALES", "在职员工", "销售一部 · 销售主管 · P6"],
	);
	assert.equal(hybridRow.recentCompany, "");
	assert.deepEqual(
		(await salesBoard("销售一部")).map((r) => r.personId),
		["HYBRID-SALES"],
	);
	assert.deepEqual(
		(await salesBoard("合成外企")).map((r) => r.personId),
		["EXT-PUB-1"],
	);

	const coeOwners = await withReadSnapshot({ account: coe }, (c) =>
		c.query("select * from person_owner"),
	);
	assert.equal(coeOwners.rowCount, 0);
	const salesTechOwner = await withReadSnapshot({ account: salesOp }, (c) =>
		c.query("select * from person_owner where person_id='EXT-TECH-1'"),
	);
	assert.equal(salesTechOwner.rowCount, 0);

	const minePool = await candidateBoard(opA, {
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
	const assigneeIds = new Set((await assigneesFor(opA)).map((u) => u.id));
	assert.equal(assigneeIds.has(opA), true);
	assert.equal(assigneeIds.has(opB), true);
	assert.equal(assigneeIds.has(techOp), true);
	assert.equal(assigneeIds.has(admin), true);
	assert.equal(assigneeIds.has(salesOp), true);
	assert.equal(assigneeIds.has(readerOnly), false);
	assert.equal(assigneeIds.has(coe), false);
	const unassigned = await candidateBoard(opA, {
		owner: "unassigned",
		tab: "members",
		page: 1,
	});
	assert.equal(unassigned.list.tab, "members");
	assert.deepEqual(
		unassigned.list.table.rows.map((r) => r.personId),
		["EXT-PUB-1"],
	);
	const bySpecificOwner = await candidateBoard(opB, {
		owner: opA,
		tab: "members",
		page: 1,
	});
	assert.equal(bySpecificOwner.list.tab, "members");
	assert.deepEqual(
		bySpecificOwner.list.table.rows.map((r) => r.personId),
		["EXT-TECH-1"],
	);
	assert.deepEqual(minePool.owners, [{ id: opA, name: "招聘顾问A" }]);
	async function expectDue(id: string, n: number) {
		const b = await followUps(id, { today: "2026-12-02", page: 1 });
		assert.deepEqual(
			[b.table.total, (await candidateTodos(id, "2026-12-02"))?.follow],
			[n, n],
		);
	}
	await expectDue(opA, 1);
	await expectDue(opB, 0);
	await changePersonOwner(opA, {
		action: "transfer",
		personId: "EXT-TECH-1",
		toUserId: techOp,
	});
	const techOwned = await candidateBoard(techOp, {
		owner: "mine",
		tab: "members",
		page: 1,
	});
	assert.equal(techOwned.list.tab, "members");
	assert.deepEqual(
		techOwned.list.table.rows.map((r) => r.personId),
		["EXT-TECH-1"],
	);
	const opAOwned = await candidateBoard(opA, {
		owner: "mine",
		tab: "members",
		page: 1,
	});
	assert.equal(opAOwned.list.tab, "members");
	assert.deepEqual(opAOwned.list.table.rows, []);
	await expectDue(opA, 0);
	await expectDue(opB, 0);
	await expectDue(techOp, 1);
	await assert.rejects(
		changePersonOwner(opB, { action: "release", personId: "EXT-TECH-1" }),
		/仅当前跟进人或管理员/,
	);
	await changePersonOwner(techOp, {
		action: "release",
		personId: "EXT-TECH-1",
	});
	assert.equal(
		(await personDetail({ account: techOp }, "EXT-TECH-1"))?.owner.id,
		null,
	);
	await expectDue(opB, 0);
	await changePersonOwner(opB, { action: "claim", personId: "EXT-TECH-1" });
	assert.equal(
		(await personDetail({ account: opB }, "EXT-TECH-1"))?.owner.id,
		opB,
	);

	const privateRoot = "tech-private-root";
	await pool.query(
		"insert into search_turn(id,owner_id,root_turn_id,raw_text,spec,trace) values($1,$2,$1,$3,$4,'[]')",
		[
			privateRoot,
			techOp,
			"寻找研发部核心架构师",
			{ conditions: [personCondition("level", "P7")] },
		],
	);

	const outcome = await search(
		{
			conditions: [
				{
					id: "external",
					label: "外部候选人",
					mode: "must",
					from: "person",
					predicate: {
						kind: "compare",
						col: "talent_type",
						op: "=",
						value: "外部候选人",
					},
				},
			],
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
	await assert.rejects(
		changeList(techOp, {
			kind: "create_list",
			name: "越权集团清单",
			root: null,
			visibility: "org",
			orgPath: ORG,
		}),
		/权限范围内/,
	);
	await assert.rejects(
		changeList(techOp, {
			kind: "create_list",
			name: "越权销售清单",
			root: null,
			visibility: "org",
			orgPath: SALES_ORG,
		}),
		/权限范围内/,
	);
	await assert.rejects(
		changeList(techOp, {
			kind: "create_list",
			name: "私有带组织",
			root: null,
			visibility: "private",
			orgPath: TECH_ORG,
		}),
		/私有清单/,
	);

	const { list: sharedList, added: sharedAdded } = await changeList(techOp, {
		kind: "create_list",
		name: "研发架构师重点寻访",
		brief: "Q4 核心架构师岗位",
		root: privateRoot,
		visibility: "org",
		orgPath: ` ${ORG} > 研发部 `,
		members: [
			{ personId: "EMP-TECH-1" },
			{ personId: "EXT-TECH-1" },
			{ personId: "EXT-PUB-1" },
		],
	});
	assert.equal(sharedAdded, 3);

	const creatorLists = await listLists(techOp);
	const creatorShared = creatorLists.find((l) => l.id === sharedList);
	assert.ok(creatorShared);
	assert.equal(creatorShared.isOwner, true);
	assert.equal(creatorShared.visibility, "org");
	assert.equal(creatorShared.orgPath, TECH_ORG);
	assert.equal(creatorShared.root, privateRoot);
	assert.equal(creatorShared.turn, privateRoot);
	assert.equal(creatorShared.title, "寻找研发部核心架构师");
	assert.equal(
		(await listBoard(techOp, sharedList, { q: "" }, 1))?.list.members,
		3,
	);

	const opALists = await listLists(opA);
	const opAShared = opALists.find((l) => l.id === sharedList);
	assert.ok(opAShared);
	assert.equal(opAShared.isOwner, false);
	assert.equal(opAShared.visibility, "org");
	assert.equal(opAShared.orgPath, TECH_ORG);
	assert.equal(opAShared.root, null);
	assert.ok(!("spec" in opAShared));
	assert.equal(opAShared.turn, null);
	assert.equal(opAShared.title, "当前职级 · P7");
	assert.equal(
		(await listBoard(opA, sharedList, { q: "" }, 1))?.list.members,
		3,
	);
	assert.equal((await homeLists(opA))[0]?.id, sharedList);
	assert.deepEqual(await linkedLists(opA, privateRoot), []);

	assert.equal(
		(await listLists(salesOp)).some((l) => l.id === sharedList),
		false,
	);
	assert.equal(await listBoard(salesOp, sharedList, { q: "" }, 1), null);

	const bannedVisible = await withReadSnapshot({ account: bannedOp }, (c) =>
		c.query("select id from sourcing_list where id=$1", [sharedList]),
	);
	assert.equal(bannedVisible.rowCount, 0);
	await assert.rejects(
		changeList(bannedOp, {
			kind: "list_upsert_member",
			listId: sharedList,
			personId: "EMP-TECH-1",
			stage: "跟进中",
		}),
		/账号不可用/,
	);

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
	await assert.rejects(
		changeList(coe, {
			kind: "list_upsert_member",
			listId: sharedList,
			personId: "EXT-TECH-1",
			stage: "跟进中",
		}),
		/找不到这位人员/,
	);
	await assert.rejects(
		changeList(coe, {
			kind: "list_upsert_member",
			listId: sharedList,
			personId: "EXT-TECH-1",
			note: "越权备注",
		}),
		/找不到这位人员/,
	);
	await assert.rejects(
		changeList(coe, {
			kind: "list_remove_member",
			listId: sharedList,
			personId: "EXT-TECH-1",
		}),
		/仅清单创建人或管理员/,
	);

	for (const edit of [
		{ kind: "list_add_people", listId: sharedList, people: ["EXT-PUB-1"] },
		{
			kind: "list_upsert_member",
			listId: sharedList,
			personId: "EXT-PUB-1",
			stage: "跟进中",
		},
		{
			kind: "list_upsert_member",
			listId: sharedList,
			personId: "EXT-PUB-1",
			note: "备注",
		},
	] satisfies SourcingCommand[])
		await assert.rejects(changeList(readerOnly, edit), /只读/);
	await assert.rejects(
		changeList(opA, {
			kind: "list_remove_member",
			listId: sharedList,
			personId: "EMP-TECH-1",
		}),
		/仅清单创建人或管理员/,
	);
	await changeList(admin, {
		kind: "list_remove_member",
		listId: sharedList,
		personId: "EXT-PUB-1",
	});
	await changeList(opA, {
		kind: "list_add_people",
		listId: sharedList,
		people: ["EXT-PUB-1"],
	});
	await changeList(coe, {
		kind: "list_upsert_member",
		listId: sharedList,
		personId: "EMP-TECH-1",
		stage: "已推荐",
	});
	await changeList(opA, {
		kind: "list_upsert_member",
		listId: sharedList,
		personId: "EXT-TECH-1",
		stage: "已推荐",
	});
	await changeList(opA, {
		kind: "list_upsert_member",
		listId: sharedList,
		personId: "EXT-PUB-1",
		stage: "跟进中",
	});
	await changeList(opA, {
		kind: "list_upsert_member",
		listId: sharedList,
		personId: "EXT-TECH-1",
		note: "本周四终面",
	});

	await assert.rejects(
		changeList(opA, {
			kind: "list_update",
			listId: sharedList,
			name: "篡改标题",
			brief: "",
			root: null,
		}),
		/仅清单创建人可以修改清单信息/,
	);
	await assert.rejects(
		changeList(opA, {
			kind: "list_set_status",
			listId: sharedList,
			status: "archived",
		}),
		/仅清单创建人可以归档或恢复/,
	);
	await assert.rejects(
		changeList(opA, { kind: "list_update", listId: sharedList, root: null }),
		/仅清单创建人可以修改清单信息/,
	);
	await assert.rejects(
		changeList(opA, { kind: "delete_list", listId: sharedList }),
		/仅清单创建人可以删除清单/,
	);

	const creatorPersonLists = await personLists(techOp, "EMP-TECH-1");
	assert.equal(creatorPersonLists.members.length, 1);
	assert.equal(creatorPersonLists.members[0]?.stage, "已推荐");
	assert.equal(creatorPersonLists.members[0]?.canRemove, true);
	assert.equal(creatorPersonLists.matches.length, 1);

	const collabPersonLists = await personLists(opA, "EMP-TECH-1");
	assert.equal(collabPersonLists.members.length, 1);
	assert.equal(collabPersonLists.members[0]?.canRemove, false);
	assert.equal(collabPersonLists.members[0]?.visibility, "org");
	assert.equal(collabPersonLists.members[0]?.stage, "已推荐");
	assert.deepEqual(collabPersonLists.matches, []);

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
	assert.deepEqual(opABoard.table.rows.map((r) => r.stage).sort(), [
		"已推荐",
		"已推荐",
		"跟进中",
	]);
	assert.deepEqual(opABoard.owners, [{ id: opB, name: "招聘顾问B" }]);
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
	const recommended = await listBoard(
		opA,
		sharedList,
		{ q: "", stage: "已推荐" },
		1,
	);
	assert.deepEqual(
		recommended?.table.rows
			.filter((r) => r.talentType === "外部候选人")
			.map((r) => [r.personId, r.stage, r.ownerId, r.ownerName]),
		[["EXT-TECH-1", "已推荐", opB, "招聘顾问B"]],
	);

	await changeList(techOp, {
		kind: "list_update",
		listId: sharedList,
		name: "研发架构师重点寻访（更新）",
		brief: "Q4 核心架构师岗位",
		root: privateRoot,
	});
	assert.equal(
		(await listLists(opA)).find((l) => l.id === sharedList)?.visibility,
		"org",
	);

	await changeList(techOp, {
		kind: "list_set_status",
		listId: sharedList,
		status: "archived",
	});
	await assert.rejects(
		changeList(opA, {
			kind: "list_upsert_member",
			listId: sharedList,
			personId: "EXT-TECH-1",
			stage: "已推荐",
		}),
		/请先恢复清单/,
	);
	await changeList(techOp, {
		kind: "list_set_status",
		listId: sharedList,
		status: "active",
	});

	const opPeople = await peoplePage({ account: opA }, "", 1);
	assert.equal(opPeople.total, 5);
	assert.equal(
		opPeople.rows.filter((row) => row.talentType === "外部候选人").length,
		2,
	);
	const coePeople = await peoplePage({ account: coe }, "", 1);
	assert.equal(coePeople.total, 3);
	assert.ok(coePeople.rows.every((row) => row.talentType === "在职员工"));
	const { list: own } = await changeList(opA, {
		kind: "create_list",
		name: "本人短名单",
		root: null,
	});
	await changeList(techOp, {
		kind: "list_upsert_member",
		listId: sharedList,
		personId: "EMP-TECH-1",
		note: "更新评审",
	});
	assert.equal((await homeLists(opA))[0]?.id, own);
	assert.equal((await listLists(opA)).find((l) => l.id === own)?.title, "");
	await pool.query(
		`with people as (
  insert into person(person_id) select 'BOARD-'||i from generate_series(1,201) i returning person_id
 ), sources as (insert into profile_source(person_id,source_kind,visibility,active,batch_key,captured_day,created_by,name,contacts,parsed)
  select person_id,'recruiting_batch','public',true,person_id,current_date,$1,replace(person_id,'BOARD-','合成成员'),'{}','{}' from people)
 insert into sourcing_list_member(list_id,person_id) select $2,person_id from people`,
		[opA, own],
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
			range: PUBLIC_RANGE,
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
	assert.equal(due.table.total, 1);
	assert.equal(due.owns, true);
	assert.equal((await candidateTodos(opX, day))?.follow, due.table.total);
	assert.deepEqual(
		due.table.rows.map((r) => [r.personId, r.nextFollowUpAt]),
		[["FU-DUE", "2026-12-01"]],
	);
	assert.equal(due.table.rows[0]?.latestNotes, "约了周三电话");
	const opYDue = await followUps(opY, { today: day, page: 1 });
	assert.deepEqual([opYDue.table.total, opYDue.owns], [1, true]);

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

	const ids = async (
		query: Omit<Parameters<typeof followUps>[1], "page" | "today">,
	) =>
		(await followUps(opX, { today: day, page: 1, ...query })).table.rows.map(
			(r) => r.personId,
		);
	assert.deepEqual(await ids({ q: "周三" }), ["FU-DUE"]);
	assert.deepEqual(await ids({ q: "跟进丙" }), []);
	assert.deepEqual(await ids({ view: "owned", intent: "开放可聊" }), [
		"FU-LATER",
	]);
	assert.deepEqual(await ids({ view: "owned", follow: "unset" }), ["FU-QUIET"]);
	assert.deepEqual(await ids({ view: "owned", follow: "week" }), []);
	assert.deepEqual(await ids({ follow: "unset" }), ["FU-DUE"]);

	const { list: mine } = await changeList(opX, {
		kind: "create_list",
		name: "跟进合成清单",
		root: null,
		members: [{ personId: "FU-DUE" }, { personId: "FU-LATER" }],
	});
	await changeList(opX, {
		kind: "list_upsert_member",
		listId: mine,
		personId: "FU-DUE",
		stage: "跟进中",
	});
	const { list: archived } = await changeList(opX, {
		kind: "create_list",
		name: "已归档合成清单",
		root: null,
		members: [{ personId: "FU-DUE" }],
	});
	await changeList(opX, {
		kind: "list_set_status",
		listId: archived,
		status: "archived",
	});
	await changeList(opY, {
		kind: "create_list",
		name: "同事私有清单",
		root: null,
		members: [{ personId: "FU-DUE" }],
	});
	const { list: shared } = await changeList(opY, {
		kind: "create_list",
		name: "同事共享清单",
		root: null,
		visibility: "org",
		orgPath: ORG,
		members: [{ personId: "FU-LATER" }],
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
		range: PUBLIC_RANGE,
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
	await addTouch(opX, "TK-1", touch);
	assert.equal(await ownerOf(), opY);
	assert.equal(await touches(), 2);
	await assert.rejects(
		addTouch(opX, "TK-1", touch, "direct"),
		/顾问乙 正处于近期跟进保护期，确认已和对方沟通后再接管/,
	);
	assert.equal(await touches(), 2);
	await addTouch(opX, "TK-1", touch, "direct", true);
	assert.equal(await ownerOf(), opX);
	assert.equal(await touches(), 3);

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

	await addTouch(admin, "TK-1", touch, "direct");
	assert.equal(await ownerOf(), admin);
	await addTouch(admin, "TK-1", touch, "direct", true);
	assert.equal(await ownerOf(), admin);
	await assert.rejects(addTouch(reader, "TK-1", touch, "direct"), /维护权限/);
});

test("批量 assign 对过保护期的他人跟进候选人禁止非管理员释放或转交第三方，仍允许分配无人跟进与认领给自己", async () => {
	const { actorOf } = await import("#/platform/auth/access");
	const { commitCommands, planCommands } = await import(
		"#/capabilities/executor"
	);
	const opA = await account("assign-guard-a", [ORG]);
	const opB = await account("assign-guard-b", [ORG]);
	const opC = await account("assign-guard-c", [ORG]);
	const actorA = actorOf(
		{
			id: opA,
			name: "非管甲",
			username: "assign-guard-a",
			role: null,
			poolAccess: "operate",
		},
		{ kind: "session" },
	);
	await addExternalCandidate({
		personId: "ASSIGN-OTHER",
		name: "他人跟进已过保护期",
		range: PUBLIC_RANGE,
		addedBy: opB,
	});
	await addExternalCandidate({
		personId: "ASSIGN-FREE",
		name: "无人跟进候选人",
		range: PUBLIC_RANGE,
		addedBy: opB,
	});
	await changePersonOwner(opB, { action: "claim", personId: "ASSIGN-OTHER" });
	await pool.query(
		"update person_owner set assigned_at = current_date - 30 where person_id = 'ASSIGN-OTHER'",
	);
	const ownerOf = async (personId: string) =>
		(
			await pool.query<{ owner_id: string }>(
				"select owner_id from person_owner where person_id=$1",
				[personId],
			)
		).rows[0]?.owner_id ?? null;

	// 1. 过保护期后，非管理员批量释放他人跟进候选人被跳过，且提示准确（不误报对方无权查看）
	const releaseOp = {
		kind: "set_owner" as const,
		mutation: {
			action: "assign" as const,
			people: ["ASSIGN-OTHER"],
			toUserId: null,
		},
	};
	const releasePlan = await planCommands(actorA, "ui", [releaseOp]);
	assert.match(releasePlan.items[0]?.warning ?? "", /由他人跟进，无权操作/);
	assert.doesNotMatch(releasePlan.items[0]?.warning ?? "", /对方无权查看/);
	const releaseCommit = await commitCommands(actorA, "ui", [releaseOp], {
		expectedDigest: releasePlan.digest,
	});
	assert.equal(releaseCommit.status, "committed");
	assert.equal(releaseCommit.result.skipped, 1);
	assert.equal(await ownerOf("ASSIGN-OTHER"), opB);

	// 2. 非管理员批量分配给第三方 opC：他人跟进的跳过，无人跟进的成功分配给 opC
	const toThirdOp = {
		kind: "set_owner" as const,
		mutation: {
			action: "assign" as const,
			people: ["ASSIGN-OTHER", "ASSIGN-FREE"],
			toUserId: opC,
		},
	};
	const toThirdPlan = await planCommands(actorA, "ui", [toThirdOp]);
	assert.match(toThirdPlan.items[0]?.warning ?? "", /1 人由他人跟进，无权操作/);
	const toThirdCommit = await commitCommands(actorA, "ui", [toThirdOp], {
		expectedDigest: toThirdPlan.digest,
	});
	assert.equal(toThirdCommit.status, "committed");
	assert.equal(toThirdCommit.result.applied, 1);
	assert.equal(await ownerOf("ASSIGN-OTHER"), opB);
	assert.equal(await ownerOf("ASSIGN-FREE"), opC);

	// 3. 过保护期后，非管理员批量认领给自己仍允许
	const claimSelfOp = {
		kind: "set_owner" as const,
		mutation: {
			action: "assign" as const,
			people: ["ASSIGN-OTHER"],
			toUserId: opA,
		},
	};
	const claimSelfCommit = await commitCommands(actorA, "ui", [claimSelfOp]);
	assert.equal(claimSelfCommit.status, "committed");
	assert.equal(claimSelfCommit.result.applied, 1);
	assert.equal(await ownerOf("ASSIGN-OTHER"), opA);
});

test("setScope 缩窄组织范围时同事务释放失去可见性的候选人归属，仍可见的保留", async () => {
	const { manageAccount, setUserScope } = await import(
		"#/capabilities/admin/accounts"
	);
	const scopeAdmin = await account("scope-owner-admin", [ORG]);
	await pool.query("update auth_user set role='admin' where id=$1", [
		scopeAdmin,
	]);
	const narrowOp = await account("scope_narrow_op", [TECH_ORG, SALES_ORG]);
	await seed([
		{
			personId: "SCOPE-EMP-TECH",
			name: "研发组织锚点",
			org: TECH_ORG,
			segments: [{ title: "工程师", months: 12 }],
		},
		{
			personId: "SCOPE-EMP-SALES",
			name: "销售组织锚点",
			org: SALES_ORG,
			segments: [{ title: "销售", months: 12 }],
		},
	]);
	await addExternalCandidate({
		personId: "SCOPE-TECH",
		name: "研发定向候选人",
		range: TECH_RANGE,
		addedBy: narrowOp,
	});
	await addExternalCandidate({
		personId: "SCOPE-SALES",
		name: "销售定向候选人",
		range: { visibility: "org", orgPath: SALES_ORG },
		addedBy: narrowOp,
	});
	await addExternalCandidate({
		personId: "SCOPE-PUB",
		name: "全公司可见候选人",
		range: PUBLIC_RANGE,
		addedBy: narrowOp,
	});
	for (const personId of ["SCOPE-TECH", "SCOPE-SALES", "SCOPE-PUB"])
		await changePersonOwner(narrowOp, { action: "claim", personId });
	const owners = async () =>
		Object.fromEntries(
			(
				await pool.query<{ person_id: string; owner_id: string }>(
					"select person_id, owner_id from person_owner where person_id = any($1)",
					[["SCOPE-TECH", "SCOPE-SALES", "SCOPE-PUB"]],
				)
			).rows.map((r) => [r.person_id, r.owner_id]),
		);
	assert.deepEqual(await owners(), {
		"SCOPE-TECH": narrowOp,
		"SCOPE-SALES": narrowOp,
		"SCOPE-PUB": narrowOp,
	});
	await setUserScope(scopeAdmin, "scope_narrow_op", [TECH_ORG], "operate");
	assert.deepEqual(await owners(), {
		"SCOPE-TECH": narrowOp,
		"SCOPE-PUB": narrowOp,
	});
	await manageAccount({
		action: "set-scope",
		username: "scope_narrow_op",
		orgs: [SALES_ORG],
	});
	assert.deepEqual(await owners(), {
		"SCOPE-PUB": narrowOp,
	});
});
