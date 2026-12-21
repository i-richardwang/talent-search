import assert from "node:assert/strict";
import { after, test } from "node:test";
import {
	account,
	conclude,
	judged,
	ORG,
	OWNER,
	openSearch,
	personLists,
	seed,
	setup,
} from "./fixture";

const stop = await setup();
after(stop);
const { pool } = await import("#/platform/db");
const { withReadSnapshot } = await import("#/platform/db/snapshot");
const { changeList, homeLists, linkedLists, listLists, listBoard } =
	await import("#/capabilities/sourcing/lists");
const { execute } = await import("#/capabilities/search/execute");
const { explainCondition } = await import("#/capabilities/search/explain");
test("个人清单在搜索链、账号与人员可见范围内运行", async () => {
	const admin = await account("sourcing-admin", [ORG]);
	await pool.query("update auth_user set role='admin' where id=$1", [admin]);
	await pool.query(
		"update auth_user set external_pool_access='none' where id=$1",
		[OWNER],
	);
	const ids = ["L-CONFIRMED", "L-PENDING", "L-MISSED", "L-EXCLUDED"] as const;
	await seed(
		ids.map((personId, i) => ({
			personId,
			name: `清单样例${i}`,
			school: i === 2 ? "设计合成大学" : "",
			segments: [
				{
					title: i === 2 ? "合成设计岗" : "合成研究岗",
					months: 12,
					description: `合成职责${i}`,
				},
			],
		})),
	);
	const root = await openSearch();
	const seek = judged("研究", ["合成研究岗"], "实际承担研究");
	const exclude = judged("排除", ["合成研究岗"], "排除结论", {
		mode: "exclude",
	});
	const boost = judged("加分", ["合成研究岗"], "加分职责", { mode: "boost" });
	const query = { conditions: [seek, exclude, boost] };
	await pool.query("update search_turn set spec=$2 where id=$1", [
		root,
		{ query },
	]);
	await conclude(root, seek.seek.criterion, true, [ids[0], ids[3]]);
	await conclude(root, exclude.seek.criterion, false, [ids[0]]);
	await conclude(root, exclude.seek.criterion, true, [ids[3]]);
	const { list, added, skipped } = await changeList(OWNER, {
		kind: "create_list",
		name: "  合成岗位  ",
		brief: "合成岗位说明",
		root,
		members: [
			{ personId: ids[0] },
			{ personId: "unknown" },
			{ personId: ids[0] },
		],
	});
	assert.equal(added, 1);
	assert.equal(skipped, 1);
	assert.equal(
		(
			await changeList(OWNER, {
				kind: "list_add_people",
				listId: list,
				people: [ids[0]],
			})
		).existing,
		1,
	);
	const joined = await Promise.all(
		[1, 2].map(() =>
			changeList(OWNER, {
				kind: "list_add_people",
				listId: list,
				people: [ids[1]],
			}),
		),
	);
	assert.deepEqual(joined.map((r) => r.added).sort(), [0, 1]);
	const official = await execute(query, root);
	assert.ok(official.order === "evidence");
	assert.deepEqual(
		official.results.map((r) => [r.person.personId, r.verification.status]),
		[
			[ids[0], "fit"],
			[ids[1], "pending"],
			[ids[3], "unfit"],
		],
		"确认踩中排除项的人留在名单末尾，标为不符",
	);
	for (const [i, id] of ids.entries()) {
		const { matches } = await personLists(OWNER, id);
		if (i === 0) assert.deepEqual(matches[0]?.labels, [seek.label]);
		assert.ok(matches.every((m) => !m.labels.includes(exclude.label)));
		assert.deepEqual(
			matches.map((m) => [m.status, m.inList, m.turnId, m.listId]),
			i < 2 ? [[i === 0 ? "matched" : "candidate", true, root, list]] : [],
		);
	}
	const otherRoot = await openSearch();
	await pool.query("update search_turn set spec=$2 where id=$1", [
		otherRoot,
		{ query },
	]);
	const other = await changeList(OWNER, {
		kind: "create_list",
		name: "独立寻访",
		root: otherRoot,
	});
	const same = await changeList(OWNER, {
		kind: "create_list",
		name: "同一需求的另一份清单",
		root,
	});
	assert.deepEqual(
		new Set((await linkedLists(OWNER, root)).map((l) => l.id)),
		new Set([same.list, list]),
	);
	assert.deepEqual(await linkedLists(admin, root), []);
	assert.deepEqual(await homeLists(admin), []);
	assert.equal((await homeLists(OWNER))[0]?.id, same.list);
	const byList = new Map(
		(await personLists(OWNER, ids[0])).matches.map((m) => [m.listId, m.status]),
	);
	assert.deepEqual(
		byList,
		new Map([
			[list, "matched"],
			[same.list, "matched"],
			[other.list, "matched"],
		]),
	);
	await changeList(OWNER, { kind: "delete_list", listId: same.list });
	await changeList(OWNER, { kind: "delete_list", listId: other.list });
	await changeList(OWNER, {
		kind: "list_update",
		listId: list,
		name: "合成岗位复核",
		brief: "更新后的说明",
		root,
	});
	assert.equal((await listLists(OWNER))[0]?.brief, "更新后的说明");
	const simpleRoot = await openSearch();
	const literal = { ...seek, seek: { patterns: ["合成设计岗"] } };
	for (const condition of [
		{
			...seek,
			seek: undefined,
			from: "person" as const,
			where: "p.school=:school",
			params: { school: "设计合成大学" },
		},
		literal,
	]) {
		const simple = { conditions: [condition] };
		await pool.query("update search_turn set spec=$2 where id=$1", [
			simpleRoot,
			{ query: simple },
		]);
		const saved = await changeList(OWNER, {
			kind: "create_list",
			name: "确定的需求",
			root: simpleRoot,
		});
		assert.deepEqual(
			(await execute(simple, simpleRoot)).results.map((r) => r.person.personId),
			[ids[2]],
		);
		const match = (await personLists(OWNER, ids[2])).matches.find(
			(m) => m.listId === saved.list,
		);
		assert.equal(match?.status, "matched");
		assert.deepEqual(match.labels, [condition.label]);
		await changeList(OWNER, { kind: "delete_list", listId: saved.list });
	}
	const { personDetail } = await import("#/capabilities/people/data");
	assert.equal(
		(await personDetail({ account: OWNER }, ids[0], { listId: list }))?.person
			.personId,
		ids[0],
	);
	assert.equal(
		await personDetail({ account: OWNER }, ids[2], { listId: list }),
		null,
	);
	assert.equal(
		await personDetail({ account: admin }, ids[0], { listId: list }),
		null,
	);
	assert.deepEqual(await listLists(admin), []);
	assert.equal(await listBoard(admin, list, { q: "" }, 1), null);
	await assert.rejects(
		changeList(admin, { kind: "delete_list", listId: list }),
	);
	await assert.rejects(
		changeList(admin, { kind: "create_list", name: "外部需求", root }),
	);
	await changeList(OWNER, {
		kind: "list_upsert_member",
		listId: list,
		personId: ids[0],
		note: "合成简评",
	});
	const noted = await listBoard(
		OWNER,
		list,
		{ q: "简评", type: "在职员工" },
		1,
	);
	assert.equal(noted?.table.total, 1);
	assert.equal(noted?.table.rows[0]?.note, "合成简评");
	await changeList(OWNER, {
		kind: "list_set_status",
		listId: list,
		status: "archived",
	});
	assert.deepEqual(await linkedLists(OWNER, root), []);
	assert.ok(!(await homeLists(OWNER)).some((l) => l.id === list));
	assert.deepEqual((await personLists(OWNER, ids[0])).matches, []);
	await changeList(OWNER, {
		kind: "list_set_status",
		listId: list,
		status: "active",
	});
	const child = "list-child";
	await pool.query(
		"insert into search_turn(id,root_turn_id,parent_turn_id,owner_id,raw_text,attempt,attempt_started_at,trace) values($1,$2,$2,$3,$4,'test-attempt',now(),'[]')",
		[child, root, OWNER, "合成补充要求"],
	);
	await pool.query(
		"update search_turn set raw_text='合成原始需求',attempt='synthetic',attempt_started_at=now(),trace='[]',attempt_done=true where id=$1",
		[root],
	);
	await pool.query(
		"insert into search_turn(id,root_turn_id,parent_turn_id,owner_id,raw_text,attempt,attempt_started_at,trace) values('list-tail',$1,$2,$3,'再次补充','test-tail',now(),'[]')",
		[root, child, OWNER],
	);
	assert.equal((await listLists(OWNER))[0]?.turn, "list-tail");
	assert.equal((await listLists(OWNER))[0]?.title, "合成原始需求");
	assert.equal(
		(await personLists(OWNER, ids[0])).matches[0]?.status,
		"matched",
	);
	await pool.query(
		"update search_turn set spec=$2,attempt_done=true where id=$1",
		[child, { conditions: [] }],
	);
	assert.deepEqual((await personLists(OWNER, ids[0])).matches, []);
	await assert.rejects(
		changeList(OWNER, { kind: "list_update", listId: list, root: child }),
	);
	await changeList(OWNER, { kind: "list_update", listId: list, root: null });
	assert.deepEqual((await personLists(OWNER, ids[0])).matches, []);
	await changeList(OWNER, { kind: "list_update", listId: list, root });
	await pool.query("delete from search_turn where id=$1", [root]);
	assert.equal((await listLists(OWNER))[0]?.root, null);
	await pool.query("delete from account_scope where user_id=$1", [OWNER]);
	const emptied = await listBoard(OWNER, list, { q: "" }, 1);
	assert.equal(emptied?.list.members, 0);
	assert.equal(emptied?.table.total, 0);
	const raw = await withReadSnapshot({ account: admin }, (c) =>
		c.query("select * from sourcing_list_member"),
	);
	assert.equal(raw.rowCount, 0);
	await changeList(OWNER, { kind: "delete_list", listId: list });
});
test("首页只列最近更新的四份进行中清单", async () => {
	const owner = await account("home-list-owner", [ORG]);
	const ids = [];
	for (let i = 0; i < 6; i++) {
		const { list } = await changeList(owner, {
			kind: "create_list",
			name: `合成岗位 ${i}`,
			root: null,
		});
		ids.push(list);
	}
	const first = ids[0] as string;
	await changeList(owner, {
		kind: "list_update",
		listId: first,
		name: "更新后的合成岗位",
		brief: "",
		root: null,
	});
	await changeList(owner, {
		kind: "list_set_status",
		listId: ids[5] as string,
		status: "archived",
	});
	assert.deepEqual(
		(await homeLists(owner)).map((l) => l.id),
		[first, ids[4], ids[3], ids[2]],
	);
});
test("历史备注条件解释使用字段含义和联系记录条数", async () => {
	for (const [op, word] of [
		["ilike", "含"],
		["~*", "符合"],
		["!~*", "不符合"],
	] as const) {
		const result = await explainCondition(
			{
				id: "t",
				label: "出海意向",
				mode: "must",
				from: "person",
				where: `exists(select 1 from touch t where t.person_id=p.person_id and t.notes ${op} :v)`,
				params: { v: op === "ilike" ? "%出海%" : "出海" },
			},
			new Map(),
		);
		const rendered = JSON.stringify(result.options);
		assert.match(rendered, /有一条联系记录/);
		assert.match(rendered, /沟通备注/);
		assert.ok(rendered.includes(word));
		assert.doesNotMatch(rendered, /unclear/);
	}
	const counted = await explainCondition(
		{
			id: "n",
			label: "多次联系",
			mode: "must",
			from: "person",
			where: "(select count(*) from touch t where t.person_id=p.person_id)>=2",
		},
		new Map(),
	);
	assert.match(JSON.stringify(counted.options), /至少 2 条联系记录/);
});

test("失效清单独立回滚，语料切换时档案保留个人清单", async () => {
	const owner = await account("isolated-list-owner", [ORG]);
	const person = "LIST-FAULT-VISIBLE";
	await seed([{ personId: person, name: "合成隔离样例", segments: [] }]);
	for (const [id, where] of [
		["invalid", "p.unknown_column = :v"],
		["valid", "p.school <> :v"],
	] as const) {
		const query = {
			conditions: [
				{
					id,
					from: "person",
					mode: "must",
					label: "学校",
					where,
					params: { v: "合成大学" },
				},
			],
		};
		await pool.query(
			"insert into search_turn(id,owner_id,root_turn_id,spec) values($1,$2,$1,$3)",
			[id, owner, { query }],
		);
		await changeList(owner, {
			kind: "create_list",
			name: id,
			members: [{ personId: person }],
			root: id,
		});
	}
	await pool.query(
		"update profile_source set school='合成学院' where person_id=$1",
		[person],
	);
	const result = await personLists(owner, person);
	assert.deepEqual(
		result.members.map((m) => m.name),
		["invalid", "valid"],
	);
	assert.deepEqual(
		result.matches.map((m) => m.listName),
		["valid"],
	);
	await seed([
		{
			personId: "MIXED-A",
			name: "标准甲",
			segments: [{ title: "甲", months: 1 }],
		},
		{
			personId: "MIXED-B",
			name: "标准乙",
			segments: [{ title: "乙", months: 1 }],
		},
	]);
	await pool.query(
		"update experience set extract_applied=person_id where person_id in ('MIXED-A','MIXED-B')",
	);
	assert.deepEqual(await personLists(owner, person), {
		members: result.members,
		matches: result.matches,
	});
	const { personDetail } = await import("#/capabilities/people/data");
	assert.equal(
		(await personDetail({ account: owner }, person))?.person.personId,
		person,
	);
});
test("批量加入遵守单次人数上限", async () => {
	const { PEOPLE_BATCH_MAX } = await import("#/kernel/paging");
	const user = await account("limit-owner", ["清单验收组织"]);
	const { list } = await changeList(user, {
		kind: "create_list",
		name: "合成大清单",
		root: null,
	});
	await assert.rejects(
		changeList(user, {
			kind: "list_add_people",
			listId: list,
			people: Array(PEOPLE_BATCH_MAX + 1).fill("合成人选"),
		}),
	);
});
