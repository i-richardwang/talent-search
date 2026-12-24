import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { UI_ORIGIN } from "#/kernel/audit";
import { TRUE } from "#/kernel/search/predicate";
import type { QueryCondition, SearchSpec } from "#/kernel/search/query";
import { account, addSource, ORG, seed, setup } from "./fixture";
import { listing } from "./listing";

const teardown = await setup();
after(teardown);

const { execute, probe } = listing(
	await import("#/capabilities/search/execute"),
);
const { findPhrases, suggest } = await import("#/capabilities/search/search");
const { discover } = await import("#/capabilities/search/discover");
const { listTerms } = await import("#/capabilities/corpus/terms");
const { personDetail, peoplePage } = await import("#/capabilities/people/data");
const { readSegments, segmentTexts } = await import(
	"#/capabilities/search/judged"
);
const { createTurn } = await import("#/capabilities/search/turn-store");
const { catalogSchema } = await import("#/platform/db/catalog-schema");
const { withCorpusSnapshot } = await import("#/platform/db/snapshot");

const { db } = await import("#/platform/db");
const { sql } = await import("drizzle-orm");

const RIDE = `${ORG}>出行事业部`;
let ride: string;
let none: string;
let chain: string;

before(async () => {
	await seed([
		{
			personId: "R1",
			name: "合成出行甲",
			org: `${RIDE}>运营部`,
			segments: [
				{
					months: 24,
					title: "调度运营",
					seqL1: "运营",
					seqL2: "调度",
					extracted: { skills: ["运力调度"] },
				},
			],
		},
		{
			personId: "F1",
			name: "合成金融乙",
			org: `${ORG}>金融事业部`,
			segments: [
				{
					months: 36,
					title: "风控建模",
					seqL1: "技术",
					seqL2: "算法",
					extracted: { skills: ["运力调度", "风控模型"] },
				},
			],
		},
		{ personId: "N1", name: "合成无部门丙", org: "", segments: [] },
	]);
	const { pool } = await import("#/platform/db");
	await pool.query("update experience set extract_applied=person_id");
	ride = await account("hr.ride", [RIDE]);
	none = await account("hr.none", []);
	chain = (
		await createTurn(ride, { kind: "spec", spec: query(everyone) }, UI_ORIGIN)
	).turnId;
});

const query = (...conditions: QueryCondition[]): SearchSpec => ({ conditions });
const dispatch: QueryCondition = {
	id: "w",
	label: "运力调度",
	mode: "must",
	from: "experience",
	seek: { patterns: ["运力调度"] },
	predicate: TRUE,
};
const everyone: QueryCondition = {
	id: "p",
	label: "任何人",
	mode: "must",
	from: "person",
	predicate: TRUE,
};
const ids = (list: { person: { personId: string } }[]) =>
	list.map((r) => r.person.personId).sort();

describe("名单和试跑只有范围里的人", () => {
	test("同一份条件，替出行的任务找只有出行的人；不属于任何任务的读全部", async () => {
		assert.deepEqual(ids((await execute(query(dispatch), chain)).results), [
			"R1",
		]);
		assert.deepEqual(ids((await execute(query(dispatch), null)).results), [
			"F1",
			"R1",
		]);
	});

	test("人的条件、试跑的人数都只数范围里的人；没有部门的人不在任何账号的范围里", async () => {
		assert.equal((await execute(query(everyone), chain)).total, 1);
		assert.equal((await execute(query(everyone), null)).total, 3);
		const { conditions, whole } = await probe(query(dispatch), chain);
		assert.deepEqual(conditions, [{ id: dispatch.id, people: 1 }]);
		assert.deepEqual(whole, { total: 1 });
	});

	test("找人任务不存在时一个人都没有", async () => {
		assert.equal((await execute(query(everyone), "no-such-turn")).total, 0);
	});
});

describe("详情和数据页", () => {
	test("范围外的人的详情和不存在的人一样是 null", async () => {
		const scope = { account: ride };
		assert.equal((await personDetail(scope, "R1"))?.person.personId, "R1");
		assert.equal(await personDetail(scope, "F1"), null);
	});

	test("数据页只列范围里的人；没有数据范围的账号一个人都看不到", async () => {
		const rows = async (id: string) =>
			(await peoplePage({ account: id }, "", 1)).rows.map((r) => r.personId);
		assert.deepEqual(await rows(ride), ["R1"]);
		assert.deepEqual(await rows(none), []);
	});
});

describe("人数、候选词和标签", () => {
	test("关键词候选只给范围里有人写的说法", async () => {
		assert.deepEqual(await suggest({ account: ride }, "what", "风控"), []);
		assert.deepEqual(
			(await suggest("all", "what", "风控")).map((s) => s.value),
			["风控模型"],
		);
	});

	test("标签页只列范围里有人写的词，人数只数范围里的人", async () => {
		const terms = (await listTerms({ account: ride }, "", 1, false)).rows;
		assert.equal(terms.find((t) => t.canonical === "运力调度")?.people, 1);
		assert.equal(
			terms.some((t) => t.canonical === "风控模型"),
			false,
		);
	});
});

describe("查询理解的工具和读经历", () => {
	test("捞说法、看目录按发起任务的账号数人", async () => {
		const [found] = await findPhrases({ chain }, ["运力调度"]);
		assert.equal(found && "people" in found ? found.people : null, 1);
		const overview = await discover({ chain }, {});
		assert.equal(overview.kind, "overview");
		if (overview.kind !== "overview") return;
		assert.equal(overview.relations.find((r) => r.name === "person")?.rows, 1);
	});

	test("读经历拿不到范围外的段", async () => {
		const { rows } = await db.execute<{ id: number; person_id: string }>(
			sql`select id, person_id from experience`,
		);
		const segments = await withCorpusSnapshot({ chain }, (store) =>
			readSegments(
				store,
				rows.map((r) => r.id),
			),
		);
		assert.deepEqual(
			segments.map((s) => s.id),
			rows.filter((r) => r.person_id === "R1").map((r) => r.id),
		);
	});
});

describe("交给模型的经历文字不因查看者而异", () => {
	test("别名、工号和联系方式登记在查看者看不到的资料里，也照样遮掉", async () => {
		await addSource({
			personId: "R1",
			kind: "recruiting_batch",
			range: { visibility: "org", orgPath: `${ORG}>金融事业部` },
			parsed: {
				name: "合成曾用名",
				contacts: { phone: "", email: "", wechat: "former_handle" },
				education: "",
				school: "",
				major: "",
				graduationYear: null,
				recruitment: "",
				experiences: [],
			},
		});
		const { pool } = await import("#/platform/db");
		const {
			rows: [who],
		} = await pool.query<{ id: number; emp_id: string }>(
			`update experience e set description=$1 || m.emp_id from employment m
			 where e.person_id='R1' and m.person_id='R1' returning e.id, m.emp_id`,
			["合成曾用名（合成出行甲，former_handle）负责运力调度，工号 "],
		);
		assert.ok(who);
		const seen = async (account: string) => {
			const { turnId } = await createTurn(
				account,
				{
					kind: "spec",
					spec: query(everyone),
				},
				UI_ORIGIN,
			);
			const segments = await withCorpusSnapshot({ chain: turnId }, (store) =>
				readSegments(store, [who.id]),
			);
			return (await segmentTexts(segments)).get(who.id)?.text;
		};
		const text = await seen(ride);
		assert.match(
			text ?? "",
			/\*\*\*（\*\*\*，\*\*\*）负责运力调度，工号 \*\*\*$/,
		);
		assert.equal(text, await seen(await account("hr.all", [ORG])));
	});
});

describe("没有声明替谁读", () => {
	test("数据目录一个人都读不到", async () => {
		const { rows } = await db.execute<{ n: number }>(
			sql`select count(*)::int as n from ${sql.identifier(catalogSchema())}.person`,
		);
		assert.equal(rows[0]?.n, 0);
	});
});

describe("范围跟着人现在在哪", () => {
	test("调进出行的人，下一次读取就在出行的范围里", async () => {
		await db.execute(
			sql`update profile_source set org_path = ${`${RIDE}>风控部`} where person_id = 'F1' and source_kind = 'hris'`,
		);
		assert.deepEqual(ids((await execute(query(dispatch), chain)).results), [
			"F1",
			"R1",
		]);
	});
});
