import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { UI_ORIGIN } from "#/kernel/audit";
import type { SearchFilters } from "#/kernel/search/params";
import type { QueryCondition, SearchSpec } from "#/kernel/search/query";
import { answerChat, judged, OWNER, seed, setup } from "./fixture";
import { listing } from "./listing";

const teardown = await setup();
after(teardown);
const { createTurn, settleCompile } = await import(
	"#/capabilities/search/turn-store"
);
const { execute, matchPerson } = listing(
	await import("#/capabilities/search/execute"),
);
const { matchInTurn, readSearchTurn } = await import(
	"#/capabilities/search/turns"
);
const { queueHashOf } = await import("#/capabilities/search/verify");
const { verifyTurn } = await import("#/agents/search/verify");
const { withCorpusSnapshot } = await import("#/platform/db/snapshot");
const { actorOf } = await import("#/platform/auth/access");
const { db } = await import("#/platform/db");
const { sql } = await import("drizzle-orm");

const actor = actorOf(
	{
		id: OWNER,
		name: "合成账号",
		username: "synthetic.owner",
		role: "user",
		poolAccess: "none",
	},
	{ kind: "session" },
);

/** 可复现的随机数：失败时按种子重放。 */
function dice(seed: number) {
	let a = seed;
	const next = () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const upTo = (n: number) => Math.floor(next() * n);
	const shuffled = <T>(list: readonly T[]) =>
		list
			.map((value) => [next(), value] as const)
			.sort(([a], [b]) => a - b)
			.map(([, value]) => value);
	return { upTo, shuffled };
}

const TITLES = ["平台", "增长", "平台增长", "带队增长", "代班平台"] as const;
type Segment = {
	at: number;
	title: (typeof TITLES)[number];
	months: number;
	kind: "internal" | "external";
};
const PEOPLE = Array.from({ length: 14 }, (_, i) => ({
	personId: `DT-${String(i).padStart(2, "0")}`,
	level: ["P5", "P6", "P7"][i % 3] ?? "",
	segments: Array.from({ length: 1 + (i % 4) }, (_, j): Segment => {
		const at = i * 10 + j;
		return {
			at,
			title: TITLES[(i + j * 2) % TITLES.length] ?? "平台",
			months: [8, 14, 20, 30][(i * 3 + j) % 4] ?? 8,
			kind: (i + j) % 2 ? "external" : "internal",
		};
	}),
}));

/** 假模型对一段经历的结论只看判据与这一段，与和谁同批、第几次问都无关。 */
function answerTo(criterion: string, at: number) {
	const n =
		(at * 7 + criterion.length * 5 + (criterion.codePointAt(0) ?? 0)) % 9;
	if (n < 3) return { verdict: "unfit" as const, score: null };
	if (n < 5) return { verdict: "borderline" as const, score: 10 * n };
	return { verdict: "fit" as const, score: 40 + 7.5 * n - ((7.5 * n) % 5) };
}

const platform = (over: Partial<QueryCondition> = {}) =>
	judged("平台", ["平台"], "做过平台建设", { minMonths: 24, ...over });
const growth = (over: Partial<QueryCondition> = {}) =>
	judged("增长", ["增长"], "负责过增长", over);
const standIn = () =>
	judged("代班", ["代班"], "只是临时代班的", { mode: "exclude" });
const leading = () => judged("带队", ["带队"], "带过团队", { mode: "boost" });
const SHAPES: [string, QueryCondition[]][] = [
	["两条必须项", [platform(), growth()]],
	["必须项、排除项与加分项", [platform(), standIn(), leading()]],
	["排除项与加分项", [standIn(), growth({ mode: "boost" })]],
	["只有加分项", [platform({ mode: "boost" }), leading()]],
];
const FILTERS: SearchFilters[] = [
	{},
	{ kind: "external" },
	{ level: ["P6", "P7"] },
];

before(async () => {
	await seed(
		PEOPLE.map(({ personId, level, segments }) => ({
			personId,
			name: `推演样例${personId.slice(3)}`,
			curLevel: level,
			segments: segments.map(({ at, title, months, kind }) => ({
				title,
				months,
				kind,
				// 一半带原文、一半只有结构化信息，两种合批方式都走到。
				...(at % 2 === 0
					? { description: `第${at}段，${title}` }
					: { [kind === "external" ? "company" : "department"]: `第${at}段` }),
			})),
		})),
	);
});

const clear = () =>
	db.execute(sql`delete from conclusion where kind = 'assess'`);
type Known = { fn_version: string; input_key: string; output: object };
const verdicts = async () =>
	(
		await db.execute<Known>(sql`
			select fn_version, input_key, output from conclusion
			where kind = 'assess' order by input_key`)
	).rows;
async function putBack(rows: readonly Known[]) {
	if (rows.length === 0) return;
	await db.execute(sql`
		insert into conclusion (kind, fn_version, input_key, output, model)
		select 'assess', v.fn_version, v.input_key, v.output, 'fake'
		from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
			as v(fn_version text, input_key text, output jsonb)`);
}

let turnOfDuty = 0;
/** 每个出口此刻给出的内容，连同它们彼此必须对得上的地方。 */
async function project(spec: SearchSpec, turnId: string) {
	// 单独取人逐个都查：每次每人只配一种筛选，几次下来轮遍全部组合。
	const duty = turnOfDuty++;
	const views = await Promise.all(
		FILTERS.map(async (filters, at) => {
			const [roster, excluded, pool] = await Promise.all(
				(["roster", "excluded", "pool"] as const).map(async (view) => {
					const outcome = await execute(spec, turnId, filters, 100, view);
					assert.ok(outcome.order === "evidence");
					return outcome;
				}),
			);
			assert.ok(roster && excluded && pool);
			const idsOf = ({ results }: typeof roster) =>
				results.map((r) => r.person.personId);
			assert.equal(roster.total, roster.results.length);
			assert.equal(roster.excluded, excluded.results.length);
			assert.equal(
				roster.total + roster.excluded + roster.unread,
				pool.results.length,
			);
			assert.ok(
				0 <= roster.frontierUnread &&
					roster.frontierUnread <= roster.remaining &&
					roster.remaining <= pool.results.length,
			);
			assert.deepEqual(excluded.facets, roster.facets);
			assert.equal(
				roster.facets.level.reduce((n, o) => n + o.n, 0),
				filters.level
					? roster.total + outsideOf(roster.facets, filters)
					: roster.total,
			);
			// 详情单独取一个人时，与他在名单、不符或未读里的那一行一字不差。
			const row = new Map(pool.results.map((r) => [r.person.personId, r]));
			await Promise.all(
				PEOPLE.filter((_, i) => (i + duty) % FILTERS.length === at).map(
					async ({ personId }) => {
						const alone = await matchInTurn(OWNER, turnId, filters, personId);
						const listed = row.get(personId);
						assert.deepEqual(
							alone,
							listed
								? {
										verification: listed.verification,
										evidence: listed.evidence,
									}
								: null,
						);
					},
				),
			);
			return {
				roster: roster.results,
				excluded: excluded.results,
				queue: idsOf(pool),
				facets: roster.facets,
				counts: [roster.excluded, roster.unread, roster.remaining],
				frontier: [roster.frontier, roster.frontierUnread],
				empty: roster.empty,
			};
		}),
	);
	const whole = views[0];
	assert.ok(whole);
	const read = await readSearchTurn(actor, turnId, 30);
	assert.ok("people" in read);
	assert.deepEqual(
		read.people.map((p) => [
			p.personId,
			"verification" in p ? p.verification : undefined,
		]),
		whole.roster.map((r) => [r.person.personId, r.verification]),
	);
	assert.equal(read.total, whole.roster.length);
	assert.deepEqual([read.excluded, read.unread, read.remaining], whole.counts);
	assert.deepEqual([read.frontier, read.frontierUnread], whole.frontier);

	const matches = await withCorpusSnapshot(
		{ account: OWNER },
		async (store) => {
			const out: [string, Awaited<ReturnType<typeof matchPerson>>][] = [];
			for (const { personId } of PEOPLE)
				out.push([personId, await matchPerson(store, spec, personId)]);
			return out;
		},
	);
	const confirmed = new Map(
		whole.roster.map((r) => [r.person.personId, r.verification.status]),
	);
	const refused = new Set(whole.excluded.map((r) => r.person.personId));
	for (const [personId, match] of matches) {
		const status = confirmed.get(personId);
		assert.equal(
			match?.status ?? null,
			!whole.queue.includes(personId) || refused.has(personId)
				? null
				: status === "fit" || status === "neutral"
					? "matched"
					: "candidate",
			personId,
		);
	}
	// 深浅含「离现在多久」，只比先后，不比会随时钟走的小数。
	const stable = JSON.parse(
		JSON.stringify({ views, matches }, (key, value) =>
			key === "depth" ? undefined : value,
		),
	);
	return { stable, whole };
}

/** 选了职级时，没选中的职级按「换成它」计数，不在当前名单里。 */
function outsideOf(
	facets: { level: { value: string; n: number }[] },
	filters: SearchFilters,
) {
	return facets.level
		.filter((o) => !filters.level?.includes(o.value))
		.reduce((n, o) => n + o.n, 0);
}

/** 直接照规则推一遍：不经过查询，只看样例经历与假模型对每一段的回答。 */
function expectedRoster(conditions: readonly QueryCondition[]) {
	const levelOf = (c: QueryCondition, s: Segment) =>
		answerTo(c.seek?.criterion ?? "", s.at).score ?? 0;
	const out: [string, number | null][] = [];
	for (const { personId, segments } of PEOPLE) {
		const hits = conditions.map((c) =>
			segments.filter((s) => s.title.includes(c.seek?.patterns[0] ?? "")),
		);
		const settled = conditions.map((c, i) => {
			const own = hits[i] ?? [];
			const long = (list: Segment[]) =>
				list.length > 0 &&
				list.reduce((n, s) => n + s.months, 0) >= (c.minMonths ?? 1);
			if (c.mode === "exclude") {
				const verdicts = own.map(
					(s) => answerTo(c.seek?.criterion ?? "", s.at).verdict,
				);
				return { recalled: true, score: verdicts.includes("fit") ? 1 : 0 };
			}
			const score = Math.max(
				0,
				...own
					.map((s) => levelOf(c, s))
					.filter((t) => t > 0 && long(own.filter((s) => levelOf(c, s) >= t))),
			);
			return { recalled: long(own), score };
		});
		const of = (mode: QueryCondition["mode"]) =>
			settled.filter((_, i) => conditions[i]?.mode === mode);
		const musts = of("must");
		if (musts.some((m) => !m.recalled || m.score === 0)) continue;
		if (of("exclude").some((x) => x.score > 0)) continue;
		const boosts = of("boost").map((b) => (b.recalled ? b.score : 0));
		out.push([
			personId,
			musts.length > 0
				? Math.min(...musts.map((m) => m.score))
				: conditions.some((c) => c.mode === "exclude")
					? null
					: Math.max(0, ...boosts) || null,
		]);
	}
	return out;
}

for (const [index, [name, conditions]] of SHAPES.entries())
	test(`${name}：事实与结论相同，名单、先后、分面、详情、清单匹配与助手读到的就相同，不管按什么次序、几个一批、中断过几次`, {
		timeout: 30_000,
	}, async () => {
		const spec: SearchSpec = { conditions };
		const { turnId, compile } = await createTurn(
			OWNER,
			{ kind: "sentence", text: name },
			UI_ORIGIN,
		);
		assert.ok(compile);
		await settleCompile(compile, { spec }, []);
		const { upTo, shuffled } = dice(20_261_222 + index);
		let leave: (() => void) | undefined;
		let slow = false;
		const restore = answerChat(async (_, prompt) => {
			const { criterion, segments } = JSON.parse(prompt) as {
				criterion: string;
				segments: { n: number; text: string }[];
			};
			if (slow) await new Promise((r) => setTimeout(r, upTo(4)));
			leave?.();
			return {
				elements: shuffled(segments).map(({ n, text }) => ({
					n,
					...answerTo(criterion, Number(/第(\d+)段/.exec(text)?.[1])),
					quote: null,
					reason: "按经历判断",
				})),
			};
		});
		const saw = new Map<string, unknown>();
		/** 同一份结论不管怎么来的，每个出口都给出同样的内容。 */
		const settle = async () => {
			const known = await verdicts();
			const now = await project(spec, turnId);
			const key = JSON.stringify(known);
			const before = saw.get(key);
			if (before) assert.deepEqual(now.stable, before);
			saw.set(key, now.stable);
			return { known, now };
		};
		try {
			await clear();
			const blank = await project(spec, turnId);
			await verifyTurn(OWNER, turnId, { mode: "frontier" });
			const straight = await settle();
			const { whole } = straight.now;
			assert.deepEqual(whole.counts.slice(1), [0, 0], "全部读完");
			assert.deepEqual(whole.queue, blank.whole.queue, "先后不随结论变");
			assert.ok(
				whole.roster.length > 1 && whole.roster.length < PEOPLE.length + 1,
			);
			const scoreOf = new Map(expectedRoster(conditions));
			assert.deepEqual(
				new Set(whole.roster.map((r) => r.person.personId)),
				new Set(scoreOf.keys()),
			);
			const scores = whole.roster.map((r) => scoreOf.get(r.person.personId));
			assert.deepEqual(
				scores,
				scores.toSorted((a, b) => (b ?? -1) - (a ?? -1)),
			);

			slow = true;
			const queueHash = queueHashOf(
				whole.queue.map((personId) => ({ personId })),
			);
			for (let round = 0; round < 2; round++) {
				await clear();
				process.env.LLM_VERIFY_CONCURRENCY = String(1 + upTo(6));
				// 随机地只读几个人、只读筛选后的、从中间接着看，读到一半就走。
				for (let step = 0; step < 3; step++) {
					const stop = new AbortController();
					let left = 1 + upTo(4);
					leave = () => {
						if (--left === 0) stop.abort();
					};
					const some = shuffled(whole.queue).slice(0, 1 + upTo(6));
					await verifyTurn(
						OWNER,
						turnId,
						step === 0
							? { mode: "people", personIds: some }
							: step === 1
								? { mode: "more", after: upTo(whole.queue.length), queueHash }
								: { mode: "frontier" },
						{ signal: stop.signal, filters: FILTERS[upTo(FILTERS.length)] },
					);
					leave = undefined;
				}
				const partly = await settle();
				// 同样的结论换个次序、换个批次写进库里，结果不变。
				await clear();
				const rows = shuffled(partly.known);
				while (rows.length > 0) await putBack(rows.splice(0, 1 + upTo(7)));
				await settle();
				await verifyTurn(OWNER, turnId, { mode: "frontier" });
				const { now } = await settle();
				// 已成定局的条件可能少读几段，摘录随之不同；去留、先后、分数与分面必须一样。
				const decided = ({ whole }: typeof now) => ({
					facets: whole.facets,
					queue: whole.queue,
					roster: whole.roster.map(({ person, verification }) => [
						person.personId,
						verification.status,
						verification.claims.map((c) => [c.status, c.complete, c.score]),
					]),
				});
				assert.deepEqual(decided(now), decided(straight.now));
				assert.deepEqual(
					new Set(now.whole.excluded.map((r) => r.person.personId)),
					new Set(whole.excluded.map((r) => r.person.personId)),
				);
				assert.deepEqual(now.stable.matches, straight.now.stable.matches);
			}
			assert.ok(saw.size > 1, "真的走到过不同的中间状态");
		} finally {
			leave = undefined;
			restore();
			delete process.env.LLM_VERIFY_CONCURRENCY;
		}
	});
