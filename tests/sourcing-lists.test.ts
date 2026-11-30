import assert from "node:assert/strict";
import { after, test } from "node:test";
import {
	account,
	conclude,
	judged,
	ORG,
	OWNER,
	openSearch,
	seed,
	setup,
} from "./fixture";

const stop = await setup();
after(stop);
const { pool } = await import("#/db");
const { withReadSnapshot } = await import("#/db/snapshot");
const { changeList, ownLists, listBoard, listExportRows, personLists } =
	await import("#/server/sourcing-lists");
const { execute } = await import("#/search/execute");
const { explainCondition } = await import("#/server/explain");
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
	const query = { conditions: [seek, exclude] };
	await pool.query("update search_turn set spec=$2 where id=$1", [
		root,
		{ query },
	]);
	await conclude(root, seek.seek.criterion, true, [ids[0], ids[3]]);
	await conclude(root, exclude.seek.criterion, false, [ids[0]]);
	await conclude(root, exclude.seek.criterion, true, [ids[3]]);
	const { list, added, skipped } = await changeList(OWNER, {
		action: "create",
		name: "  合成岗位  ",
		brief: "合成岗位说明",
		root,
		people: [ids[0], "unknown", ids[0]],
	});
	assert.equal(added, 1);
	assert.equal(skipped, 1);
	assert.equal(
		(await changeList(OWNER, { action: "add", list, people: [ids[0]] }))
			.existing,
		1,
	);
	const joined = await Promise.all(
		[1, 2].map(() =>
			changeList(OWNER, { action: "add", list, people: [ids[1]] }),
		),
	);
	assert.deepEqual(joined.map((r) => r.added).sort(), [0, 1]);
	const official = await execute(query, root);
	assert.deepEqual(
		official.results.map((r) => r.person.personId),
		[ids[0]],
	);
	for (const [i, id] of ids.entries()) {
		const { matches } = await personLists(OWNER, id);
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
		action: "create",
		name: "独立寻访",
		brief: "",
		people: [],
		root: otherRoot,
	});
	const same = await changeList(OWNER, {
		action: "create",
		name: "同一需求的另一份清单",
		brief: "",
		people: [],
		root,
	});
	const byList = new Map(
		(await personLists(OWNER, ids[0])).matches.map((m) => [m.listId, m.status]),
	);
	assert.deepEqual(
		byList,
		new Map([
			[list, "matched"],
			[same.list, "matched"],
			[other.list, "candidate"],
		]),
	);
	await changeList(OWNER, { action: "delete", list: same.list });
	await changeList(OWNER, { action: "delete", list: other.list });
	await changeList(OWNER, {
		action: "edit",
		list,
		name: "合成岗位复核",
		brief: "更新后的说明",
		root,
	});
	assert.equal((await ownLists(OWNER))[0]?.brief, "更新后的说明");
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
			action: "create",
			name: "确定的需求",
			brief: "",
			people: [],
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
		await changeList(OWNER, { action: "delete", list: saved.list });
	}
	assert.deepEqual(await ownLists(admin), []);
	assert.equal(await listBoard(admin, list, { q: "" }, 1), null);
	await assert.rejects(changeList(admin, { action: "delete", list }));
	await assert.rejects(
		changeList(admin, {
			action: "create",
			name: "外部需求",
			brief: "",
			people: [],
			root,
		}),
	);
	await changeList(OWNER, {
		action: "note",
		list,
		person: ids[0],
		note: "合成简评",
	});
	assert.equal(
		(await listBoard(OWNER, list, { q: "简评", type: "在职员工" }, 1))?.table
			.total,
		1,
	);
	assert.equal(
		(await listExportRows(OWNER, list, { q: "简评" }))[0]?.note,
		"合成简评",
	);
	const exports = await pool.query(
		"select person_ids from audit_event where user_id=$1 and action='export'",
		[OWNER],
	);
	assert.deepEqual(exports.rows, [{ person_ids: [ids[0]] }]);
	await changeList(OWNER, { action: "status", list, status: "archived" });
	assert.deepEqual((await personLists(OWNER, ids[0])).matches, []);
	await changeList(OWNER, { action: "status", list, status: "active" });
	const child = "list-child";
	await pool.query(
		"insert into search_turn(id,root_turn_id,parent_turn_id,owner_id,raw_text,attempt,attempt_started_at,trace) values($1,$2,$2,$3,$4,'test-attempt',now(),'[]')",
		[child, root, OWNER, "合成补充要求"],
	);
	assert.equal((await ownLists(OWNER))[0]?.turn, child);
	assert.equal((await ownLists(OWNER))[0]?.title, "合成补充要求");
	assert.equal(
		(await personLists(OWNER, ids[0])).matches[0]?.status,
		"matched",
	);
	await pool.query(
		"update search_turn set spec=$2,attempt_done=true where id=$1",
		[child, { conditions: [] }],
	);
	assert.equal((await ownLists(OWNER))[0]?.hasConditions, false);
	assert.deepEqual((await personLists(OWNER, ids[0])).matches, []);
	await assert.rejects(
		changeList(OWNER, { action: "link", list, root: child }),
	);
	await changeList(OWNER, { action: "link", list, root: null });
	assert.deepEqual((await personLists(OWNER, ids[0])).matches, []);
	await changeList(OWNER, { action: "link", list, root });
	await pool.query("delete from search_turn where id=$1", [root]);
	assert.equal((await ownLists(OWNER))[0]?.root, null);
	await pool.query("delete from account_scope where user_id=$1", [OWNER]);
	assert.equal((await ownLists(OWNER))[0]?.members, 0);
	assert.equal((await listBoard(OWNER, list, { q: "" }, 1))?.table.total, 0);
	const raw = await withReadSnapshot({ account: admin }, (c) =>
		c.query("select * from sourcing_list_member"),
	);
	assert.equal(raw.rowCount, 0);
	await changeList(OWNER, { action: "delete", list });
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
