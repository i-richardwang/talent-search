import assert from "node:assert/strict";
import { test } from "node:test";
import {
	aggregatePersonVerification,
	type ClaimStatus,
	needsVerification,
	segmentConclusions,
	type VerificationClaim,
} from "#/kernel/search/verification";

const assessed = ["fit", "borderline", "pending", "unfit"] as const;
const states = [...assessed, "absent"] as const;

function segmentsOf(statuses: readonly (typeof assessed)[number][]) {
	return statuses.map((status, i) => ({
		experienceId: i + 1,
		result:
			status === "pending"
				? null
				: {
						verdict: status,
						reason: String(i),
						score: status === "unfit" ? null : i + 1,
						quote: status === "unfit" ? null : String(i),
					},
	}));
}

function claim(
	mode: VerificationClaim["mode"],
	status: ClaimStatus,
	conditionId: string = mode,
): VerificationClaim {
	return {
		conditionId,
		mode,
		segments: status === "absent" ? [] : segmentsOf([status]),
	};
}

test("段落按符合、边界、待核验、不符合的优先级汇总，同级保留最高分证据；没有命中段是未命中而不是不符", () => {
	for (const a of assessed)
		for (const b of assessed)
			for (const c of assessed) {
				const values = [a, b, c];
				const expected = assessed.find((s) => values.includes(s));
				assert.ok(expected);
				const [result] = aggregatePersonVerification("x", [
					{ conditionId: "must", mode: "must", segments: segmentsOf(values) },
				]).claims;
				assert.equal(result?.status, expected);
				const index = expected === "unfit" ? 0 : values.lastIndexOf(expected);
				assert.equal(
					result?.experienceId,
					expected === "pending" ? null : index + 1,
				);
				assert.equal(
					result?.reason,
					expected === "pending" ? null : String(index),
				);
				assert.equal(
					result?.score,
					expected === "fit" || expected === "borderline" ? index + 1 : null,
				);
				assert.equal(
					result?.quote,
					expected === "fit" || expected === "borderline"
						? String(index)
						: null,
				);
			}
	assert.deepEqual(
		aggregatePersonVerification("x", [claim("boost", "absent")]).claims,
		[
			{
				conditionId: "boost",
				mode: "boost",
				status: "absent",
				experienceId: null,
				score: null,
				quote: null,
				reason: null,
			},
		],
	);
});

test("必须与排除互为对偶：二十五种组合均不受加分状态影响，未命中的必须项不成立、未命中的排除项没踩", () => {
	// 行是必须项、列是排除项，顺序同 states：符合、边界、待核验、不符、未命中
	const matrix = [
		["unfit", "borderline", "pending", "fit", "fit"],
		["unfit", "borderline", "borderline", "borderline", "borderline"],
		["unfit", "borderline", "pending", "pending", "pending"],
		["unfit", "unfit", "unfit", "unfit", "unfit"],
		["unfit", "unfit", "unfit", "unfit", "unfit"],
	];
	for (const [i, must] of states.entries())
		for (const [j, exclude] of states.entries())
			for (const boost of states) {
				const result = aggregatePersonVerification("x", [
					claim("must", must),
					claim("exclude", exclude),
					claim("boost", boost),
				]);
				assert.equal(
					result.status,
					matrix[i]?.[j],
					`${must} × ${exclude} × ${boost}`,
				);
				assert.equal(result.claims[2]?.status, boost);
			}
	// 互换必须与排除并把符合与不符对调，结论不变。
	const dual = { fit: "unfit", unfit: "fit", absent: "fit" } as const;
	const flip = (s: ClaimStatus): ClaimStatus =>
		s in dual ? dual[s as keyof typeof dual] : s;
	for (const a of states)
		for (const b of states)
			assert.equal(
				aggregatePersonVerification("x", [
					claim("must", a),
					claim("exclude", b),
				]).status,
				aggregatePersonVerification("x", [
					claim("exclude", flip(a)),
					claim("must", flip(b)),
				]).status,
				`${a} × ${b}`,
			);
	assert.equal(
		aggregatePersonVerification("x", [claim("exclude", "absent")]).status,
		"fit",
	);
});

test("仅有加分项要核验时取最佳结论；全都没命中或不符的人不判不符，只是没拿到加分", () => {
	const best = ["fit", "borderline", "pending"] as const;
	for (const a of states)
		for (const b of states) {
			const v = aggregatePersonVerification("x", [
				claim("boost", a, "a"),
				claim("boost", b, "b"),
			]);
			assert.equal(v.status, best.find((s) => s === a || s === b) ?? "neutral");
			assert.notEqual(v.status, "unfit");
			assert.equal(needsVerification(v), a === "pending" || b === "pending");
		}
	assert.equal(aggregatePersonVerification("x", []).status, "neutral");
});

test("必须项已有结论时，仍待核验的加分项照样要核验", () => {
	for (const must of ["fit", "unfit"] as const) {
		const v = aggregatePersonVerification("x", [
			claim("must", must),
			claim("boost", "pending"),
		]);
		assert.equal(v.status, must);
		assert.ok(needsVerification(v));
	}
	assert.ok(
		!needsVerification(
			aggregatePersonVerification("x", [
				claim("must", "fit"),
				claim("boost", "absent"),
			]),
		),
	);
});

test("逐段结论只列已有结论的段，条件与经历一一对应", () => {
	assert.deepEqual(
		segmentConclusions([
			{
				conditionId: "one",
				mode: "must",
				segments: segmentsOf(["fit", "pending", "unfit"]),
			},
			claim("exclude", "absent"),
		]).map(({ conditionId, experienceId, result }) => [
			conditionId,
			experienceId,
			result.verdict,
		]),
		[
			["one", 1, "fit"],
			["one", 3, "unfit"],
		],
	);
});
