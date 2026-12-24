import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { UI_ORIGIN } from "#/kernel/audit";
import {
	VERIFY_FRONTIER,
	type VerifyCounts,
} from "#/kernel/search/verification";
import {
	AssessmentStream,
	answerChat,
	judged,
	OWNER,
	seed,
	setup,
} from "./fixture";
import { listing } from "./listing";

const teardown = await setup();
after(teardown);
const { createTurn, settleCompile } = await import(
	"#/capabilities/search/turn-store"
);
const { execute } = listing(await import("#/capabilities/search/execute"));
const { verifyTurn } = await import("#/agents/search/verify");
const { db } = await import("#/platform/db");
const { sql } = await import("drizzle-orm");

before(async () => {
	await seed(
		Array.from({ length: VERIFY_FRONTIER }, (_, i) => ({
			personId: `QC-${String(i).padStart(3, "0")}`,
			name: `质检样例${i}`,
			segments: [{ title: "质检", department: `质检${i}组`, months: 12 }],
		})),
	);
});

const spec = { conditions: [judged("qc", ["质检"], "负责质检")] };

/** 首轮四个请求都停在流中，自动核验仅放行第一条。 */
async function measure(turnId: string, mode: "frontier" | "more") {
	const batches: string[][] = [];
	const wave = Promise.withResolvers<void>();
	const full = Promise.withResolvers<void>();
	const confirmed = Promise.withResolvers<void>();
	let active = 0;
	let peak = 0;
	const restore = answerChat(async (_, prompt) => {
		const { segments } = JSON.parse(prompt) as {
			segments: { n: number; text: string }[];
		};
		batches.push(segments.map((s) => s.text));
		peak = Math.max(peak, ++active);
		if (batches.length === 4) wave.resolve();
		const items = segments.map(({ n }) => ({
			n,
			verdict: "fit",
			score: 90,
			quote: null,
			reason: "负责质检",
		}));
		const early = mode === "frontier" && batches.length === 1;
		async function* stream() {
			const body = JSON.stringify({ elements: items });
			const split = early ? body.indexOf("},{") + 3 : 0;
			if (split) yield body.slice(0, split);
			await full.promise;
			active--;
			yield body.slice(split);
		}
		return new AssessmentStream(stream());
	});
	const running = verifyTurn(
		OWNER,
		turnId,
		{ mode },
		{
			onProgress: (progress) => {
				if (progress.confirmed > 0) confirmed.resolve();
			},
		},
	);
	const list = () => execute(spec, turnId, {}, VERIFY_FRONTIER);
	let counts: VerifyCounts | null;
	try {
		await Promise.race([wave.promise, running]);
		const sizes = batches.slice(0, 4).map((batch) => batch.length);
		assert.deepEqual(
			sizes.sort((a, b) => a - b),
			[12, 12, 12, 12],
		);
		if (mode === "frontier") await Promise.race([confirmed.promise, running]);
		const first = await list();
		assert.equal(first.total, mode === "frontier" ? 1 : 0);
		assert.equal(active, 4);
	} finally {
		wave.resolve();
		full.resolve();
		counts = await running.finally(restore);
	}
	assert.deepEqual(counts, { verified: VERIFY_FRONTIER, cached: 0, failed: 0 });
	assert.equal(peak, 4);
	assert.ok(batches.every((batch) => batch.length <= 12));
	const texts = batches.flat().sort();
	assert.equal(texts.length, VERIFY_FRONTIER);
	assert.equal(new Set(texts).size, VERIFY_FRONTIER);
	return { calls: batches.length, texts, final: await list() };
}

test("同一批 150 人：四批都在途时首条可见；与接着看相比不漏读、不重复，最终名单一致", async () => {
	const { turnId, compile } = await createTurn(
		OWNER,
		{ kind: "sentence", text: "质检" },
		UI_ORIGIN,
	);
	assert.ok(compile);
	await settleCompile(compile, { spec }, []);
	const normal = await measure(turnId, "more");
	await db.execute(sql`delete from conclusion where kind = 'assess'`);
	const early = await measure(turnId, "frontier");
	assert.equal(normal.calls, Math.ceil(VERIFY_FRONTIER / 12));
	assert.equal(early.calls, normal.calls);
	assert.deepEqual(early.texts, normal.texts);
	assert.equal(early.final.total, VERIFY_FRONTIER);
	assert.deepEqual(early.final, normal.final);
});

test("150 人两条约束逐段到达，补读下一条件时仍按批发出", async () => {
	const { turnId, compile } = await createTurn(
		OWNER,
		{ kind: "sentence", text: "两条质检要求" },
		UI_ORIGIN,
	);
	assert.ok(compile);
	const conditions = ["检验入库", "检验出库"].map((criterion, i) =>
		judged(`qc-${i}`, ["质检"], criterion),
	);
	await settleCompile(compile, { spec: { conditions } }, []);
	const batches: string[][] = [];
	const restore = answerChat((_, prompt) => {
		const { criterion, segments } = JSON.parse(prompt) as {
			criterion: string;
			segments: { n: number; text: string }[];
		};
		batches.push(segments.map(({ text }) => criterion + text));
		return new AssessmentStream(
			(async function* () {
				const items = segments.map(({ n }) =>
					JSON.stringify({
						n,
						verdict: "fit",
						reason: "负责质检",
						score: 90,
						quote: null,
					}),
				);
				yield '{"elements":[';
				for (const [i, item] of items.entries()) {
					yield item + (i === items.length - 1 ? "]}" : ",");
					await new Promise<void>((resolve) => setImmediate(resolve));
				}
			})(),
		);
	});
	try {
		const result = await verifyTurn(OWNER, turnId, { mode: "frontier" });
		assert.deepEqual(result, {
			verified: VERIFY_FRONTIER,
			cached: 0,
			failed: 0,
		});
		assert.equal(batches.flat().length, VERIFY_FRONTIER * 2);
		assert.equal(new Set(batches.flat()).size, VERIFY_FRONTIER * 2);
		const full = 2 * Math.ceil(VERIFY_FRONTIER / 12);
		assert.ok(
			batches.length <= full + 4,
			JSON.stringify(batches.map((b) => b.length)),
		);
	} finally {
		restore();
	}
});
