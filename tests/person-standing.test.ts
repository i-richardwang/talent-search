import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { UI_ORIGIN } from "#/kernel/audit";
import type { SearchFilters } from "#/kernel/search/params";
import type { QueryCondition, SearchSpec } from "#/kernel/search/query";
import type { Verdict } from "#/kernel/search/verification";
import { judged, OWNER, seed, setup } from "./fixture";
import { listing } from "./listing";

const teardown = await setup();
after(teardown);
const { createTurn, settleCompile } = await import(
	"#/capabilities/search/turn-store"
);
const { execute, matchPerson } = listing(
	await import("#/capabilities/search/execute"),
);
const { matchInTurn } = await import("#/capabilities/search/turns");
const { saveVerdicts } = await import("#/capabilities/search/judged");
const { verdictKeySql } = await import("#/capabilities/search/verdict");
const { withCorpusSnapshot } = await import("#/platform/db/snapshot");
const { db } = await import("#/platform/db");
const { sql } = await import("drizzle-orm");

before(async () => {
	const one = (personId: string, ...titles: [string, number][]) => ({
		personId,
		name: `归属样例${personId}`,
		curLevel: "P6",
		segments: titles.map(([title, months], i) => ({
			title,
			months,
			...(i % 2
				? { kind: "external" as const, companyTag: "大厂" }
				: { department: "合成部门" }),
		})),
	});
	await seed([
		one("PS-fit", ["供应链", 24]),
		one("PS-edge", ["供应链", 24]),
		one("PS-out", ["供应链", 24]),
		one("PS-half", ["供应链", 24], ["供应链", 12]),
		one("PS-doubt", ["供应链", 24], ["代班", 6]),
		one("PS-veto", ["供应链", 24], ["代班", 6]),
		one("PS-long", ["供应链", 20], ["供应链", 20]),
		one("PS-none", ["行政", 24]),
	]);
});

/** 给一个人第 at 段经历写下结论。 */
async function conclude(
	criterion: string,
	personId: string,
	verdict: Verdict,
	at = 0,
) {
	const { rows } = await db.execute<{ key: string }>(sql`
		select ${verdictKeySql(criterion)} as key from experience e
		where e.person_id = ${personId} order by e.id`);
	const content = rows[at]?.key.split(":")[1];
	assert.ok(content);
	await saveVerdicts([
		{
			criterion,
			content,
			verdict,
			score: { fit: 90, borderline: 40, unfit: null }[verdict],
			quote: null,
			reason: "按经历判断",
		},
	]);
}

async function searchOf(...conditions: QueryCondition[]) {
	const { turnId, compile } = await createTurn(
		OWNER,
		{ kind: "sentence", text: "合成需求" },
		UI_ORIGIN,
	);
	assert.ok(compile);
	const spec: SearchSpec = { conditions };
	await settleCompile(compile, { spec }, []);
	return {
		match: (personId: string) =>
			withCorpusSnapshot({ account: OWNER }, (store) =>
				matchPerson(store, spec, personId),
			),
		alone: (personId: string, filters: SearchFilters = {}) =>
			matchInTurn(OWNER, turnId, filters, personId),
		list: async (
			filters: SearchFilters = {},
			view: "roster" | "excluded" = "roster",
			limit = 100,
		) => {
			const outcome = await execute(spec, turnId, filters, limit, view);
			assert.ok(outcome.order === "evidence");
			return {
				...outcome,
				ids: outcome.results.map((r) => r.person.personId),
			};
		},
	};
}

test("清单匹配只听名单的结论：全部读完且符合才算匹配，边界、没读完、排除项拿不准的是待确认，不符的不提", async () => {
	const work = "做过供应链";
	const stand = "只是代班的";
	const s = await searchOf(
		judged("供应链", ["供应链"], work),
		judged("代班", ["代班"], stand, { mode: "exclude" }),
	);
	for (const id of ["PS-fit", "PS-half", "PS-doubt", "PS-veto"])
		await conclude(work, id, "fit");
	await conclude(work, "PS-edge", "borderline");
	await conclude(work, "PS-out", "unfit");
	await conclude(stand, "PS-doubt", "borderline", 1);
	await conclude(stand, "PS-veto", "fit", 1);
	const expected = {
		"PS-fit": "matched",
		"PS-edge": "candidate",
		"PS-half": "candidate",
		"PS-doubt": "candidate",
		"PS-long": "candidate",
		"PS-out": null,
		"PS-veto": null,
		"PS-none": null,
	};
	for (const [id, status] of Object.entries(expected))
		assert.equal((await s.match(id))?.status ?? null, status, id);
	assert.deepEqual((await s.match("PS-fit"))?.labels, ["供应链"]);
	const { ids, results } = await s.list();
	assert.deepEqual(new Set(ids), new Set(["PS-fit", "PS-doubt", "PS-edge"]));
	const doubt = results.find((r) => r.person.personId === "PS-doubt");
	assert.equal(doubt?.verification.status, "borderline");
	assert.equal(doubt?.verification.claims[0]?.score, 90);
	assert.ok(
		ids.indexOf("PS-doubt") < ids.indexOf("PS-edge"),
		"按必须项的分数排，不因排除项拿不准沉底",
	);
});

test("只有加分项时人人都算匹配上：读过不符的照样是匹配，读出边界或没读完的待确认", async () => {
	const bonus = "懂供应链";
	const s = await searchOf(
		judged("供应链", ["供应链"], bonus, { mode: "boost" }),
	);
	await conclude(bonus, "PS-fit", "fit");
	await conclude(bonus, "PS-out", "unfit");
	await conclude(bonus, "PS-edge", "borderline");
	for (const [id, status, labels] of [
		["PS-fit", "matched", ["供应链"]],
		["PS-out", "matched", []],
		["PS-none", "matched", []],
		["PS-edge", "candidate", []],
		["PS-half", "candidate", []],
	] as const)
		assert.deepEqual(await s.match(id), { status, labels }, id);
});

test("筛掉没读完的那一段后得到确认的人：名单、分面、详情都有他，点开的人与名单同步", async () => {
	const work = "管过供应链";
	const s = await searchOf(judged("供应链", ["供应链"], work));
	await conclude(work, "PS-half", "fit", 1);
	const whole = await s.list();
	assert.deepEqual(whole.ids, []);
	assert.equal(whole.unread, 7);
	assert.deepEqual(whole.facets.companyTag, []);
	assert.equal(
		(await s.alone("PS-half"))?.verification.claims[0]?.complete,
		false,
	);

	const filters = { kind: "external" } satisfies SearchFilters;
	const narrowed = await s.list(filters);
	assert.deepEqual(narrowed.ids, ["PS-half"]);
	assert.deepEqual(narrowed.facets.companyTag, [{ value: "大厂", n: 1 }]);
	assert.deepEqual(narrowed.facets.kind, [{ value: "external", n: 1 }]);
	assert.deepEqual(
		narrowed.facets.level.map(({ value, n }) => [value, n]),
		[["P6", 1]],
	);
	const alone = await s.alone("PS-half", filters);
	const [row] = narrowed.results;
	assert.deepEqual(alone, {
		verification: row?.verification,
		evidence: row?.evidence,
	});
	assert.equal(alone?.verification.claims[0]?.complete, true);
	assert.equal(await s.alone("PS-fit", filters), null, "筛掉的人不是候选人");
});

test("排在加载范围之外、或归入不符的人，单独取到的结论与他那一行相同", async () => {
	const work = "干过供应链";
	const s = await searchOf(judged("供应链", ["供应链"], work));
	await conclude(work, "PS-fit", "fit");
	await conclude(work, "PS-edge", "borderline");
	await conclude(work, "PS-out", "unfit");
	const first = await s.list({}, "roster", 1);
	assert.deepEqual(first.ids, ["PS-fit"]);
	assert.equal(first.total, 2);
	const second = (await s.list()).results[1];
	assert.deepEqual(await s.alone("PS-edge"), {
		verification: second?.verification,
		evidence: second?.evidence,
	});
	const [out] = (await s.list({}, "excluded")).results;
	const alone = await s.alone("PS-out");
	assert.equal(alone?.verification.status, "unfit");
	assert.deepEqual(alone, {
		verification: out?.verification,
		evidence: out?.evidence,
	});
	assert.equal(await s.alone("PS-none"), null);
	assert.equal(await s.alone("不存在"), null);
});

test("累计时长：两段都符合才够长的人，读完一段还待确认，第二段不符就归入不符", async () => {
	const work = "长期做供应链";
	const s = await searchOf(
		judged("供应链", ["供应链"], work, { minMonths: 36 }),
	);
	await conclude(work, "PS-long", "fit");
	assert.equal((await s.match("PS-long"))?.status, "candidate");
	assert.equal((await s.match("PS-fit"))?.status, undefined, "总共不够三年");
	await conclude(work, "PS-long", "unfit", 1);
	assert.equal(await s.match("PS-long"), null);
	assert.deepEqual((await s.list({}, "excluded")).ids, ["PS-long"]);
});
