import assert from "node:assert/strict";
import { test } from "node:test";
import {
	aggregatePersonVerification,
	needsVerification,
	type VerificationClaim,
	type VerificationStatus,
} from "#/kernel/search/verification";

const states = ["fit", "borderline", "pending", "unfit"] as const;
function claim(
	mode: VerificationClaim["mode"],
	...statuses: VerificationStatus[]
): VerificationClaim {
	return {
		conditionId: mode,
		mode,
		segments: statuses.map((status, i) => ({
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
		})),
	};
}

test("段落按符合、边界、待核验、不符合的优先级汇总，同级保留最高分证据", () => {
	for (const a of states)
		for (const b of states)
			for (const c of states) {
				const values = [a, b, c];
				const expected = states.find((s) => values.includes(s));
				assert.ok(expected);
				const [result] = aggregatePersonVerification("x", [
					claim("must", ...values),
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
});

test("必须和排除条件的十六种组合均不受加分状态影响", () => {
	const matrix = [
		["unfit", "borderline", "pending", "fit"],
		["unfit", "borderline", "borderline", "borderline"],
		["unfit", "borderline", "pending", "pending"],
		["unfit", "unfit", "unfit", "unfit"],
	];
	for (const [i, a] of states.entries())
		for (const [j, b] of states.entries())
			for (const d of states) {
				const result = aggregatePersonVerification("x", [
					claim("must", a),
					claim("exclude", b),
					claim("boost", d),
				]);
				assert.equal(result.status, matrix[i]?.[j]);
				assert.equal(result.claims[2]?.status, d);
			}
	assert.equal(
		aggregatePersonVerification("x", [claim("exclude")]).status,
		"fit",
	);
});

test("仅加分时按最佳结论汇总，必须条件已确定时仍检查加分项是否待核验", () => {
	for (const a of states)
		for (const b of states) {
			const v = aggregatePersonVerification("x", [
				claim("boost", a),
				claim("boost", b),
			]);
			assert.equal(
				v.status,
				states.find((s) => s === a || s === b),
			);
			assert.equal(needsVerification(v), a === "pending" || b === "pending");
		}
	assert.equal(aggregatePersonVerification("x", []).status, "fit");
	const v = aggregatePersonVerification("x", [
		claim("must", "fit"),
		claim("boost", "pending"),
	]);
	assert.equal(v.status, "fit");
	assert.ok(needsVerification(v));
});
