import assert from "node:assert/strict";
import { test } from "node:test";
import {
	aggregatePersonVerification,
	type ClaimStatus,
	canRecheck,
	claimStanding,
	needsVerification,
	personBadge,
	personScore,
	personStatusOf,
	personTier,
	snapScore,
	standingOf,
	type VerificationClaim,
} from "#/kernel/search/verification";

const assessed = ["fit", "borderline", "pending", "unfit"] as const;
const states = [...assessed, "absent"] as const;

const scoreAt = (status: (typeof assessed)[number], i: number) =>
	({ fit: 75 + 5 * i, borderline: 5 + 5 * i, pending: null, unfit: null })[
		status
	];

function segmentsOf(statuses: readonly (typeof assessed)[number][]) {
	return statuses.map((status, i) => ({
		experienceId: i + 1,
		result:
			status === "pending"
				? null
				: {
						verdict: status,
						reason: String(i),
						score: scoreAt(status, i),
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
				assert.equal(result?.score, scoreAt(expected, index));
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

const scored = (
	mode: VerificationClaim["mode"],
	status: ClaimStatus,
	score: number | null = null,
) => ({ mode, status, score, complete: status !== "pending" });

test("匹配分：有必须项或排除项时只看必须项，取最低的一条，缺一条就没有分数；只有加分项时才取最高的一条", () => {
	const table: [string, ReturnType<typeof scored>[], number | null][] = [
		[
			"只有必须项",
			[scored("must", "fit", 95), scored("must", "borderline", 40)],
			40,
		],
		[
			"必须项没看完",
			[scored("must", "fit", 95), scored("must", "pending")],
			null,
		],
		[
			"加分项不抬高必须项",
			[scored("must", "borderline", 40), scored("boost", "fit", 100)],
			40,
		],
		[
			"加分项不顶替没有分数的必须项",
			[scored("must", "pending"), scored("boost", "fit", 100)],
			null,
		],
		[
			"排除项拿不准不拉低必须项",
			[scored("must", "fit", 100), scored("exclude", "borderline", 5)],
			100,
		],
		["只有排除项", [scored("exclude", "borderline", 30)], null],
		[
			"排除项加上加分项",
			[scored("exclude", "absent"), scored("boost", "borderline", 5)],
			null,
		],
		[
			"只有加分项",
			[
				scored("boost", "borderline", 60),
				scored("boost", "fit", 85),
				scored("boost", "unfit"),
			],
			85,
		],
		["什么都不用读", [], null],
	];
	for (const [name, claims, expected] of table)
		assert.equal(personScore(claims), expected, name);
	assert.deepEqual(
		(["fit", "borderline", "pending", "unfit"] as const).map((status) =>
			personTier([{ mode: "must", status }]),
		),
		[2, 1, 0, 0],
	);
});

test("结论标签：写着符合时分数必在 75 以上，写着边界时必在 75 以下；排除项拿不准只另挂提醒", () => {
	const scoresOf = (status: ClaimStatus) =>
		status === "fit" ? [75, 100] : status === "borderline" ? [5, 70] : [null];
	const variants = (mode: VerificationClaim["mode"]) =>
		states.flatMap((s) => scoresOf(s).map((score) => scored(mode, s, score)));
	const optional = (mode: VerificationClaim["mode"]) => [
		[],
		...variants(mode).map((c) => [c]),
	];
	let shown = 0;
	for (const must of optional("must"))
		for (const second of optional("must"))
			for (const exclude of optional("exclude"))
				for (const boost of optional("boost")) {
					const claims = [...must, ...second, ...exclude, ...boost].map(
						(c, i) => ({
							...c,
							conditionId: String(i),
							experienceId: null,
							quote: null,
							reason: null,
						}),
					);
					const status = personStatusOf(claims);
					const { verdict, doubted } = personBadge({ status, claims });
					assert.equal(
						doubted,
						status !== "unfit" && exclude[0]?.status === "borderline",
					);
					if (verdict?.score == null) continue;
					shown++;
					assert.ok(["fit", "borderline"].includes(verdict.status));
					assert.equal(
						verdict.status === "fit",
						verdict.score >= 75,
						JSON.stringify(claims.map((c) => [c.mode, c.status, c.score])),
					);
				}
	assert.ok(shown > 100);
	const badge = (...claims: ReturnType<typeof scored>[]) => {
		const full = claims.map((c, i) => ({
			...c,
			conditionId: String(i),
			experienceId: null,
			quote: null,
			reason: null,
		}));
		return personBadge({ status: personStatusOf(full), claims: full });
	};
	assert.deepEqual(
		badge(scored("must", "fit", 100), scored("exclude", "borderline", 40)),
		{ verdict: { status: "fit", score: 100 }, doubted: true },
	);
	assert.deepEqual(
		badge(scored("exclude", "borderline", 40), scored("boost", "fit", 90)),
		{ verdict: null, doubted: true },
	);
	assert.deepEqual(
		badge(scored("exclude", "fit", 90), scored("exclude", "borderline", 40)),
		{ verdict: { status: "unfit", score: null }, doubted: false },
	);
	assert.deepEqual(badge(scored("boost", "unfit")), {
		verdict: null,
		doubted: false,
	});
});

test("读出过结论的人才能重新核验，加分项不符的也算；没读过或没有命中段的不能", () => {
	const recheck = (...statuses: ClaimStatus[]) =>
		canRecheck(
			aggregatePersonVerification(
				"x",
				statuses.map((s, i) => claim("boost", s, String(i))),
			),
		);
	assert.ok(recheck("unfit"));
	assert.ok(recheck("pending", "borderline"));
	assert.ok(!recheck("pending"));
	assert.ok(!recheck("absent"));
	assert.ok(!recheck("pending", "absent"));
	assert.ok(!recheck());
});

type Weighed = Parameters<typeof claimStanding>[1][number];
const seg = (
	verdict: Weighed["verdict"],
	months: number,
	score: number | null = null,
): Weighed => ({ verdict, months, score });

test("时长门槛：分数取「不低于它的经历合起来够长」的最高一档", () => {
	const M = 36;
	const table: [string, Weighed[], ReturnType<typeof claimStanding>][] = [
		[
			"高分段不够长，靠边界段凑够",
			[seg("fit", 20, 95), seg("borderline", 20, 60)],
			{ mode: "must", status: "borderline", complete: true, score: 60 },
		],
		[
			"高分段自己就够长，边界段不拉低",
			[seg("fit", 40, 95), seg("borderline", 20, 60)],
			{ mode: "must", status: "fit", complete: true, score: 95 },
		],
		[
			"去掉不符的段后不够长",
			[seg("fit", 20, 95), seg("unfit", 20)],
			{ mode: "must", status: "unfit", complete: true, score: null },
		],
		[
			"剩下的全部符合也不够长，不必再读",
			[seg("unfit", 20), seg(null, 20)],
			{ mode: "must", status: "unfit", complete: true, score: null },
		],
		[
			"剩下的还可能凑够",
			[seg("fit", 20, 95), seg(null, 20)],
			{ mode: "must", status: "pending", complete: false, score: null },
		],
		[
			"已经够长，但还有段没读",
			[seg("fit", 36, 80), seg(null, 20)],
			{ mode: "must", status: "fit", complete: false, score: 80 },
		],
		[
			"边界段已够长，没读的段还可能抬高",
			[seg("borderline", 36, 30), seg(null, 36)],
			{ mode: "must", status: "borderline", complete: false, score: 30 },
		],
		[
			"没有命中段",
			[],
			{ mode: "must", status: "absent", complete: true, score: null },
		],
	];
	for (const [name, segments, expected] of table)
		for (const mode of ["must", "boost"] as const)
			assert.deepEqual(
				claimStanding(mode, segments, M),
				{ ...expected, mode },
				`${mode} · ${name}`,
			);
	// 不设门槛时有一段就算，取最高分。
	assert.equal(
		claimStanding("must", [seg("fit", 1, 95), seg("borderline", 60, 60)]).score,
		95,
	);
	// 排除项踩中一段就算，不看时长。
	assert.equal(claimStanding("exclude", [seg("fit", 1, 80)], M).status, "fit");
});

test("时长门槛：与逐档试算一致；提前定下的结论不会被后读出的段推翻", () => {
	const options: Pick<Weighed, "verdict" | "score">[] = [
		{ verdict: "fit", score: 95 },
		{ verdict: "fit", score: 75 },
		{ verdict: "borderline", score: 60 },
		{ verdict: "borderline", score: 5 },
		{ verdict: "unfit", score: null },
	];
	const months = [6, 18, 30];
	const finals = options.flatMap((a) =>
		options.flatMap((b) => options.map((c) => [a, b, c])),
	);
	for (const M of [1, 12, 36, 48, 60])
		for (const final of finals) {
			const whole = final.map((s, i) => ({ ...s, months: months[i] }));
			// 定义本身：从高到低试每一个可能的分数，取第一个够时长的。
			const expected =
				[95, 75, 60, 5].find(
					(t) =>
						whole
							.filter((s) => (s.score ?? 0) >= t)
							.reduce((sum, s) => sum + (s.months ?? 0), 0) >= M,
				) ?? null;
			const settled = claimStanding("must", whole, M);
			assert.equal(settled.score, expected);
			assert.equal(settled.complete, true);
			assert.equal(
				settled.status,
				expected === null ? "unfit" : expected >= 75 ? "fit" : "borderline",
			);
			for (let mask = 1; mask < 8; mask++) {
				const partial = claimStanding(
					"must",
					whole.map((s, i) =>
						mask & (1 << i) ? { ...s, verdict: null, score: null } : s,
					),
					M,
				);
				if (partial.complete) assert.deepEqual(partial, settled);
				// 已知的分数是下限，读得越多只会升不会降。
				assert.ok((settled.score ?? 0) >= (partial.score ?? 0));
				assert.ok(partial.status !== "unfit" || settled.status === "unfit");
			}
		}
});

test("时长门槛：证据取刚好凑够时长的那一段，说明为什么是这个分数", () => {
	const { claims } = aggregatePersonVerification("x", [
		{
			conditionId: "a",
			mode: "must",
			minMonths: 36,
			segments: [
				{
					experienceId: 1,
					months: 20,
					result: {
						verdict: "fit",
						score: 95,
						quote: "主导",
						reason: "负责整条线",
					},
				},
				{
					experienceId: 2,
					months: 20,
					result: {
						verdict: "borderline",
						score: 60,
						quote: "参与",
						reason: "只参与一部分",
					},
				},
			],
		},
	]);
	assert.deepEqual(claims, [
		{
			conditionId: "a",
			mode: "must",
			status: "borderline",
			complete: true,
			score: 60,
			experienceId: 2,
			quote: "参与",
			reason: "只参与一部分",
		},
	]);
});

test("同档的段谁先传入都一样：有分数的先用，再按经历编号取，结论、分数与依据都不变", () => {
	const segment = (experienceId: number, score: number | null) => ({
		experienceId,
		months: 12,
		result: {
			verdict: "fit" as const,
			score,
			quote: null,
			reason: String(experienceId),
		},
	});
	const segments = [segment(1, null), segment(2, 75), segment(3, 75)];
	const orders = [
		[0, 1, 2],
		[0, 2, 1],
		[1, 0, 2],
		[1, 2, 0],
		[2, 0, 1],
		[2, 1, 0],
	];
	for (const [minMonths, score, experienceId] of [
		[12, 75, 2],
		[24, 75, 3],
		[36, null, 1],
	] as const)
		for (const order of orders) {
			const [settled] = aggregatePersonVerification("x", [
				{
					conditionId: "a",
					mode: "must",
					minMonths,
					segments: order.flatMap((i) => segments[i] ?? []),
				},
			]).claims;
			assert.deepEqual(
				[settled?.status, settled?.score, settled?.experienceId],
				["fit", score, experienceId],
				`累计 ${minMonths} 个月，顺序 ${order}`,
			);
		}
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

test("名单与详情共用一套算法：逐段结论直接算，与带证据一起算，结果相同", () => {
	for (const must of states)
		for (const exclude of states) {
			const inputs = [claim("must", must), claim("exclude", exclude)];
			const standings = inputs.map(({ mode, segments }) =>
				claimStanding(
					mode,
					segments.map(({ result }) => ({
						verdict: result?.verdict ?? null,
						score: result?.score ?? null,
					})),
				),
			);
			const person = aggregatePersonVerification("x", inputs);
			assert.equal(personStatusOf(standings), person.status);
			assert.equal(standingOf(standings), standingOf(person.claims));
			assert.equal(personScore(standings), personScore(person.claims));
		}
});
