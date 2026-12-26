import assert from "node:assert/strict";
import { after, test } from "node:test";
import { UI_ORIGIN } from "#/kernel/audit";
import { historyKey } from "#/kernel/history";
import { claim } from "./conditions";
import { account, ORG, setup } from "./fixture";

const stop = await setup();
after(stop);

const { pool } = await import("#/platform/db");
const { actorOf } = await import("#/platform/auth/access");
const { resolveDeployment } = await import("#/kernel/modules");
const { withDeployment } = await import("#/platform/runtime/deployment");
const { listHistory } = await import("#/capabilities/workspace/history");
const { quickLookup } = await import("#/capabilities/quick-lookup");
const sessions = await import("#/capabilities/workspace/sessions");
const { createCopilotSession } = await import("./seed-helpers");
const { createTurn, deleteSearch } = await import(
	"#/capabilities/search/turn-store"
);

type Actor = ReturnType<typeof actorOf>;

const actorFor = (id: string) =>
	actorOf(
		{ id, name: id, username: id, role: "user", poolAccess: "operate" },
		{ kind: "session" },
	);

async function person(id: string) {
	await account(id, [ORG]);
	return actorFor(id);
}

const searched = async (actor: Actor, what: string, from?: string) =>
	(
		await createTurn(
			actor.id,
			{
				kind: "spec",
				spec: {
					conditions: [claim(what)],
				},
			},
			UI_ORIGIN,
			from,
		)
	).turnId;

/** 把一条记录排到时间线上的第几分钟；同一分钟的并列。 */
const placeSearch = (id: string, minute: number) =>
	pool.query(
		"update search_turn set created_at = timestamptz '2026-01-01 00:00Z' + $2 * interval '1 minute' where id = $1",
		[id, minute],
	);
const placeSession = (id: string, minute: number) =>
	pool.query(
		"update copilot_session set updated_at = timestamptz '2026-01-01 00:00Z' + $2 * interval '1 minute' where id = $1",
		[id, minute],
	);

const keysOf = async (actor: Actor, options = {}) =>
	(await listHistory(actor, { size: 50, ...options })).rows.map(historyKey);

test("对话和独立搜索按时间排在一起；对话里的搜索不另占一行，时长由数据库算", async () => {
	const actor = await person("history_merge");
	const before = await searched(actor, "较早的搜索");
	const inside = await searched(actor, "对话里的搜索");
	const later = await searched(actor, "较晚的搜索");
	const { id } = await createCopilotSession(actor, {
		searchRootId: inside,
		title: "合成对话",
	});
	const revised = await searched(actor, "对话里改过的搜索", inside);
	await placeSearch(before, 1);
	await placeSession(id, 2);
	await placeSearch(later, 3);

	const page = await listHistory(actor, { size: 50 });
	assert.deepEqual(page.rows.map(historyKey), [
		`search:${later}`,
		`session:${id}`,
		`search:${before}`,
	]);
	assert.equal(page.total, 3);
	assert.equal(page.next, null);
	const talk = page.rows[1];
	assert.ok(talk?.kind === "session");
	assert.equal(talk.latestTurnId, revised, "点开对话接着看最后一轮");
	assert.equal(talk.running, false);
	assert.ok(page.rows.every((row) => row.ageSeconds > 0));
});

test("翻页不重不漏：同一时刻的记录、中途删掉和新增的都不错位", async () => {
	const actor = await person("history_pages");
	const made: string[] = [];
	for (let i = 0; i < 5; i++) {
		const id = await searched(actor, `第 ${i} 次`);
		await placeSearch(id, 7);
		made.push(id);
	}
	const { id: talk } = await createCopilotSession(actor, {
		title: "同一时刻的对话",
	});
	await placeSession(talk, 7);

	const all = await keysOf(actor);
	assert.equal(all.length, 6);
	const first = await listHistory(actor, { size: 2 });
	assert.deepEqual(first.rows.map(historyKey), all.slice(0, 2));
	assert.equal(first.total, 6);
	const seen = first.rows[0];
	if (seen?.kind === "search") await deleteSearch(actor.id, seen.turnId);
	else await sessions.deleteCopilotSession(actor, talk);
	const added = await searched(actor, "翻页途中的新搜索");

	const rest: string[] = [];
	for (let after = first.next; after; ) {
		const page = await listHistory(actor, { after, size: 2 });
		rest.push(...page.rows.map(historyKey));
		after = page.next;
	}
	assert.deepEqual(rest, all.slice(2));
	assert.equal((await keysOf(actor))[0], `search:${added}`);
	for (const after of ["invalid", "[]", '["2026-01-01","x"]', 3])
		await assert.rejects(listHistory(actor, { after, size: 2 }), /游标无效/);
});

test("只看得到自己的；没有 AI 助手的部署里对话不出现，它带的搜索照常列出", async () => {
	const mine = await person("history_mine");
	const other = await person("history_other");
	const inside = await searched(mine, "对话里的搜索");
	const { id } = await createCopilotSession(mine, {
		searchRootId: inside,
		title: "我的对话",
	});
	assert.deepEqual(await keysOf(mine), [`session:${id}`]);
	assert.deepEqual(await keysOf(other), []);
	assert.equal((await listHistory(other, { size: 5 })).total, 0);

	await withDeployment(
		resolveDeployment({ TALENT_EDITION: "search" }),
		async () => {
			const narrowed = actorFor("history_mine");
			assert.equal(narrowed.abilities["copilot:use"], false);
			assert.deepEqual(await keysOf(narrowed), [`search:${inside}`]);
		},
	);
});

test("快捷检索按标题和原话找历史，通配符按字面算", async () => {
	const actor = await person("history_lookup");
	const { id } = await createCopilotSession(actor, {
		title: "推荐算法 100% 对话",
	});
	await createCopilotSession(actor, { title: "无关的对话" });
	const found = async (q: string) =>
		(await quickLookup(actor, q)).history.map(historyKey);
	assert.deepEqual(await found("推荐算法"), [`session:${id}`]);
	assert.deepEqual(await found("0% 对"), [`session:${id}`]);
	assert.deepEqual(await found("推_算法"), []);
	assert.equal((await found("")).length, 2);
});
