import assert from "node:assert/strict";
import { test } from "node:test";
import {
	aggregatePersonVerification,
	type ClaimStatus,
	claimStatusOf,
	needsVerification,
	personScore,
	personStatusOf,
	personTier,
	snapScore,
	standingOf,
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
				assert.equal(result?.complete, !values.includes("pending"));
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
				complete: true,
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
			assert.equal(
				needsVerification(v.claims),
				a === "pending" || b === "pending",
			);
		}
	assert.equal(aggregatePersonVerification("x", []).status, "neutral");
});

test("必须项成立后仍要读加分项；已确定不符的人什么都不必再读", () => {
	const reading = (must: ClaimStatus, boost: ClaimStatus) =>
		needsVerification(
			aggregatePersonVerification("x", [
				claim("must", must),
				claim("boost", boost),
			]).claims,
		);
	assert.ok(reading("fit", "pending"));
	assert.ok(reading("borderline", "pending"));
	assert.ok(!reading("unfit", "pending"));
	assert.ok(!reading("fit", "absent"));
});

test("归类：任一约束确定不成立就是不符，其余约束全部读完才算确认", () => {
	const standing = (
		...parts: [VerificationClaim["mode"], Parameters<typeof segmentsOf>[0]][]
	) =>
		standingOf(
			aggregatePersonVerification(
				"x",
				parts.map(([mode, statuses], i) => ({
					conditionId: String(i),
					mode,
					segments: segmentsOf(statuses),
				})),
			).claims,
		);
	assert.equal(standing(["must", ["fit", "unfit"]]), "confirmed");
	assert.equal(standing(["must", ["borderline"]]), "confirmed");
	assert.equal(standing(["must", ["fit", "pending"]]), "unread");
	assert.equal(standing(["must", ["unfit", "pending"]]), "unread");
	assert.equal(standing(["must", ["unfit", "unfit"]]), "excluded");
	assert.equal(standing(["exclude", ["fit", "pending"]]), "excluded");
	assert.equal(standing(["exclude", ["borderline"]]), "confirmed");
	assert.equal(standing(["exclude", ["unfit", "pending"]]), "unread");
	assert.equal(standing(["exclude", []]), "confirmed");
	assert.equal(
		standing(["must", ["pending"]], ["must", ["unfit"]]),
		"excluded",
	);
	assert.equal(standing(["must", ["fit"]], ["exclude", ["pending"]]), "unread");
	assert.equal(standing(["boost", ["pending"]]), "confirmed");
	assert.equal(
		standing(["must", ["fit"]], ["boost", ["pending"]]),
		"confirmed",
	);
	assert.equal(standing(), "confirmed");
});

test("分数按结论分段校验，归到最近的 5 分档，段外一律不收", () => {
	const table: [Parameters<typeof snapScore>[0], number, number | null][] = [
		["fit", 74, null],
		["fit", 75, 75],
		["fit", 77, 75],
		["fit", 78, 80],
		["fit", 99, 100],
		["fit", 100, 100],
		["fit", 101, null],
		["borderline", 0, null],
		["borderline", 1, 5],
		["borderline", 7, 5],
		["borderline", 8, 10],
		["borderline", 72, 70],
		["borderline", 74, 70],
		["borderline", 75, null],
		["borderline", 32.5, null],
	];
	for (const [verdict, score, expected] of table)
		assert.equal(snapScore(verdict, score), expected, `${verdict} ${score}`);
	assert.equal(snapScore("fit", null), null);
	assert.equal(snapScore("fit", undefined), null);
	for (let score = 75; score <= 100; score++)
		assert.ok((snapScore("fit", score) ?? 0) >= 75);
	for (let score = 1; score <= 74; score++) {
		const snapped = snapScore("borderline", score) ?? 0;
		assert.ok(snapped >= 5 && snapped <= 70 && snapped % 5 === 0);
	}
});

test("匹配分：必须项取最低的一条，缺一条就没有分数；没有必须项时取加分项最高的一条", () => {
	const scored = (
		mode: VerificationClaim["mode"],
		status: ClaimStatus,
		score: number | null = null,
	) => ({ mode, status, score });
	assert.equal(
		personScore([
			scored("must", "fit", 95),
			scored("must", "borderline", 40),
			scored("boost", "fit", 100),
		]),
		40,
	);
	assert.equal(
		personScore([scored("must", "fit", 95), scored("must", "pending")]),
		null,
	);
	assert.equal(
		personScore([
			scored("boost", "borderline", 60),
			scored("boost", "fit", 85),
			scored("boost", "unfit"),
		]),
		85,
	);
	assert.equal(personScore([scored("exclude", "borderline", 30)]), null);
	assert.equal(personScore([]), null);
	assert.deepEqual(
		(["fit", "borderline", "pending", "unfit"] as const).map((status) =>
			personTier([{ mode: "must", status }]),
		),
		[2, 1, 0, 0],
	);
});

test("已有结论与要不要接着核验分开：还有段没核验时，结论先按已知的最好证据给，核验继续", () => {
	const person = (
		mode: VerificationClaim["mode"],
		statuses: Parameters<typeof segmentsOf>[0],
	) =>
		aggregatePersonVerification("x", [
			{ conditionId: mode, mode, segments: segmentsOf(statuses) },
		]);
	// 必须项：边界 + 未核验，剩下那段可能符合，所以不能停在边界。
	const must = person("must", ["borderline", "pending"]);
	assert.equal(must.status, "borderline");
	assert.equal(must.claims[0]?.experienceId, 1);
	assert.equal(must.claims[0]?.complete, false);
	assert.ok(needsVerification(must.claims));
	assert.equal(person("must", ["borderline", "fit"]).status, "fit");
	// 排除项：边界 + 未核验，剩下那段若踩中，这个人就是不符。
	const exclude = person("exclude", ["borderline", "pending"]);
	assert.equal(exclude.status, "borderline");
	assert.ok(needsVerification(exclude.claims));
	assert.equal(person("exclude", ["borderline", "fit"]).status, "unfit");
	// 已经符合也把剩下的段核验完：逐段结论影响名次与依据。
	const settled = person("must", ["fit", "pending"]);
	assert.equal(settled.status, "fit");
	assert.ok(needsVerification(settled.claims));
	for (const statuses of [
		["fit"],
		["borderline", "unfit"],
		["unfit", "unfit"],
	] as const)
		assert.ok(!needsVerification(person("must", statuses).claims));
	assert.ok(!needsVerification([]));
});

test("一条条件和一个人的结论各有一个共用算法", () => {
	assert.equal(claimStatusOf([]), "absent");
	assert.equal(claimStatusOf([null, "unfit"]), "pending");
	assert.equal(claimStatusOf(["unfit", "borderline", null]), "borderline");
	assert.equal(claimStatusOf(["unfit", "unfit"]), "unfit");
	for (const must of states)
		for (const exclude of states)
			assert.equal(
				personStatusOf([
					{ mode: "must", status: must },
					{ mode: "exclude", status: exclude },
				]),
				aggregatePersonVerification("x", [
					claim("must", must),
					claim("exclude", exclude),
				]).status,
			);
});
