import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import {
	canonical,
	type Predicate,
	predicateKey,
	predicateSchema,
} from "#/kernel/search/predicate";
import type { WhereText } from "#/kernel/search/query";
import { setup } from "./fixture";

const teardown = await setup();
after(teardown);

const { compilePredicate, predicateText } = await import(
	"#/platform/db/predicate-sql"
);
const { parseWhereToPredicate, restricted } = await import(
	"#/platform/db/sandbox"
);
const { db } = await import("#/platform/db");
const { sql } = await import("drizzle-orm");

const E = { from: "experience", seeks: true } as const;
const P = { from: "person" } as const;

/** 提示词示例、验收用例与演示里出现过的写法。 */
const WRITTEN: [typeof E | typeof P, WhereText][] = [
	[E, { where: "true" }],
	[
		E,
		{
			where:
				"e.kind = 'external' and e.company_tag = :tag and e.experience_type <> 'internship' and coalesce(e.title, '') not ilike :t",
			params: { tag: "头部大厂", t: "%实习%" },
		},
	],
	[
		E,
		{
			where: "e.title is null or e.title not ilike :t",
			params: { t: "%实习%" },
		},
	],
	[E, { where: "e.months >= 6 and (e.company is null or e.company <> '甲')" }],
	[E, { where: "e.company_tag is null or e.company_tag not in ('甲','乙')" }],
	[E, { where: "e.title is null or e.title !~* '实习|外包'" }],
	[E, { where: "e.industries is null or not ('外卖' = any(e.industries))" }],
	[
		E,
		{ where: "e.industries is null or not (e.industries && array['甲','乙'])" },
	],
	[E, { where: "not (e.title is null or e.title not ilike '%实习%')" }],
	[
		P,
		{
			where:
				"p.level_rank is null or p.level_rank <> (select s.rank from scale s where s.stream = 'level' and s.value = 'P6')",
		},
	],
	[E, { where: ":ind = any(e.main_industries)", params: { ind: "外卖" } }],
	[E, { where: "e.industries && array['外卖','零售']::text[]" }],
	[E, { where: "e.industries @> array['外卖','零售']" }],
	[E, { where: "'外卖' <> all(e.industries)" }],
	[E, { where: "h.route = 'skill' and h.engagement in ('主导','参与')" }],
	[E, { where: "e.end_date is null or e.months between 12 and 36" }],
	[
		E,
		{
			where:
				"e.title ~* '增长|获客' and not (e.kind = 'internal' and e.seq_l1 = '销售')",
		},
	],
	[E, { where: "e.end_date >= current_date - interval '18 months'" }],
	[
		E,
		{
			where:
				"not exists (select 1 from experience x where x.person_id = e.person_id and x.start_date > e.start_date)",
		},
	],
	[
		P,
		{
			where:
				"p.level_rank >= (select s.rank from scale s where s.stream = 'level' and s.value = :band)",
			params: { band: "P7" },
		},
	],
	[
		P,
		{
			where:
				"(select count(*) from rating r where r.person_id = p.person_id and r.stream = 'perf' and r.period_end >= current_date - interval '3 years' and r.value_rank >= (select s.rank from scale s where s.stream = 'perf' and s.value = :band)) >= :times",
			params: { band: "A", times: 2 },
		},
	],
	[
		P,
		{
			where:
				"exists (select 1 from rating a join rating b on b.person_id = a.person_id and b.stream = a.stream and b.period_start = a.period_end + 1 where a.person_id = p.person_id and a.stream = 'perf' and a.value = 'A' and b.value = 'A')",
		},
	],
	[
		P,
		{
			where:
				"exists (select 1 from rating r where r.person_id = p.person_id and r.stream = 'perf' and r.value = 'A' and not exists (select 1 from rating l where l.person_id = p.person_id and l.stream = r.stream and l.period_end > r.period_end))",
		},
	],
	[
		P,
		{
			where:
				"exists (select 1 from interview iv where iv.person_id = p.person_id and exists (select 1 from interview_round ir where ir.process_id = iv.id and ir.comment ilike '%沟通%'))",
		},
	],
	[
		P,
		{
			where:
				"(select count(distinct x.company) from experience x where x.person_id = p.person_id and x.kind = 'external') >= 3 and (select sum(x.months) from experience x where x.person_id = p.person_id) >= 60",
		},
	],
	[
		P,
		{
			where:
				"exists (select 1 from rating r where r.person_id = p.person_id group by r.person_id having count(*) >= 2)",
		},
	],
];

async function parsed(
	{ where, params = {} }: WhereText,
	scope: typeof E | typeof P,
): Promise<Predicate> {
	const result = await parseWhereToPredicate(where, params, scope);
	assert.ok(result.ok, `${where}：${result.ok ? "" : result.problem}`);
	return result.predicate;
}

describe("写法与判断树互相转换", () => {
	test("写回 SQL 再解析，还是同一棵树；存进数据库再读出来也是", async () => {
		for (const [scope, text] of WRITTEN) {
			const tree = await parsed(text, scope);
			const again = await parsed(predicateText(tree, scope), scope);
			assert.equal(predicateKey(again), predicateKey(tree), text.where);
			assert.deepEqual(
				predicateSchema.parse(JSON.parse(JSON.stringify(tree))),
				tree,
			);
		}
	});

	test("每一种写法编译出的语句在只读角色下都跑得通", async () => {
		await db.transaction((tx) =>
			restricted(tx, async () => {
				for (const [scope, text] of WRITTEN) {
					const compiled = compilePredicate(await parsed(text, scope), scope);
					assert.ok(compiled.ok);
					await tx.execute(
						scope.from === "person"
							? sql`select count(*) from person p where ${compiled.sql}`
							: sql`select count(*) from experience e cross join lateral (
								select 'skill'::text as route, null::text as phrase, null::text as engagement) h
								where ${compiled.sql}`,
					);
				}
			}),
		);
	});
});

describe("身份", () => {
	const kind: Predicate = {
		kind: "compare",
		col: "kind",
		op: "=",
		value: "external",
	};
	const long: Predicate = {
		kind: "compare",
		col: "months",
		op: ">=",
		value: 12,
	};

	test("并列的先后、多余的括号与重复不算不同", () => {
		assert.equal(
			predicateKey({ kind: "and", items: [kind, long] }),
			predicateKey({
				kind: "and",
				items: [long, { kind: "and", items: [kind, long] }],
			}),
		);
		assert.notEqual(
			predicateKey({ kind: "and", items: [kind, long] }),
			predicateKey({ kind: "or", items: [kind, long] }),
		);
	});

	test("否定落到最里面的判断上，取值相同的写法归成一种", () => {
		assert.deepEqual(
			canonical({
				kind: "not",
				item: { kind: "in", col: "level_band", values: ["P6"] },
			}),
			{ kind: "compare", col: "level_band", op: "<>", value: "P6" },
		);
	});
});

describe("没填的算不算", () => {
	const without: Predicate = {
		kind: "like",
		col: "title",
		pattern: "%实习%",
		caseInsensitive: true,
		negated: true,
	};
	const blank: Predicate = { kind: "null", col: "title", isNull: true };
	const orBlank: Predicate = { ...without, includeNull: true };

	test("「没填，或者不含」只有一种保存写法，三种 SQL 写法都归到它", async () => {
		for (const where of [
			"e.title is null or e.title not ilike '%实习%'",
			"e.title not ilike '%实习%' or e.title is null",
			"coalesce(e.title, '') not ilike '%实习%'",
			"not (coalesce(e.title, '') ilike '%实习%')",
		])
			assert.deepEqual(await parsed({ where }, E), orBlank, where);
		assert.deepEqual(
			predicateText(orBlank, E).where,
			"e.title is null or e.title not ilike :v1",
		);
	});

	test("同一列上的几个否定判断一起带上，别的列与没有否定判断的列不动", () => {
		const company: Predicate = {
			kind: "compare",
			col: "company",
			op: "<>",
			value: "甲",
		};
		assert.deepEqual(
			canonical({ kind: "or", items: [without, company, blank] }),
			{ kind: "or", items: [orBlank, company] },
		);
		const positive: Predicate = {
			kind: "compare",
			col: "title",
			op: "=",
			value: "运营",
		};
		assert.deepEqual(canonical({ kind: "or", items: [blank, positive] }), {
			kind: "or",
			items: [blank, positive],
		});
		const outer: Predicate = { ...blank, up: 1 };
		assert.deepEqual(canonical({ kind: "or", items: [outer, without] }), {
			kind: "or",
			items: [outer, without],
		});
	});

	test("反过来说时不化简成肯定判断，再反一次回到原样", () => {
		const flipped = canonical({ kind: "not", item: orBlank });
		assert.deepEqual(flipped, { kind: "not", item: orBlank });
		assert.deepEqual(canonical({ kind: "not", item: flipped }), orBlank);
	});

	test("只有否定判断能带；肯定判断带了，外来的树被拒，内部归一时去掉", () => {
		const positives: Predicate[] = [
			{ kind: "compare", col: "company", op: "=", value: "甲" },
			{ kind: "in", col: "company", values: ["甲", "乙"] },
			{ kind: "like", col: "title", pattern: "%甲%" },
			{ kind: "regex", col: "title", pattern: "甲" },
			{ kind: "array", col: "industries", op: "overlap", values: ["甲"] },
			{
				kind: "array",
				col: "industries",
				op: "contains",
				values: ["甲", "乙"],
			},
			{ kind: "scale", col: "level_rank", op: ">=", value: "P6" },
		];
		for (const p of positives) {
			const marked = { ...p, includeNull: true } as Predicate;
			assert.equal(predicateSchema.safeParse(marked).success, false, p.kind);
			assert.deepEqual(canonical(marked), p);
		}
		assert.equal(
			predicateSchema.safeParse({ ...blank, includeNull: true }).success,
			false,
		);
		assert.equal(
			predicateSchema.safeParse({ ...without, coalesceBlank: true }).success,
			false,
		);
	});

	test("coalesce 配上连空文本都对得上的写法，说明怎么改", async () => {
		for (const pattern of ["%", "%%", ""])
			for (const op of ["ilike", "not ilike"]) {
				const result = await parseWhereToPredicate(
					`coalesce(e.title, '') ${op} :t`,
					{ t: pattern },
					E,
				);
				assert.equal(result.ok, false);
				assert.match(result.ok ? "" : result.problem, /is not null/);
			}
	});
});

/** 每一列都有填了的和没填的，并且两两组合。 */
const ROWS = sql`with scale(stream, value, rank) as (values ('level', 'P6', 6), ('level', 'P7', 7)),
	texts(v) as (values ('增长实习生'), ('运营'), (null)),
	numbers(v) as (values (6), (7), (null::int)),
	lists(v) as (values (array['甲']), (array['甲','乙']), (null::text[]))`;
const EXPERIENCES = sql`(select t.v as title, c.v as company, n.v as months, l.v as industries
	from texts t, texts c, numbers n, lists l) e`;
const PEOPLE = sql`(select t.v as school, c.v as major, n.v as level_rank, g.v as graduation_year
	from texts t, texts c, numbers n, numbers g) p`;

describe("归一与解析都不改变三值结果（真库，含没填的行）", () => {
	test("各种 coalesce 与 is null 写法，和原样执行这段 SQL 的结果逐行一致", async () => {
		for (const where of [
			"coalesce(e.title, '') not ilike '%实习%'",
			"coalesce(e.title, '') ilike '%实习%'",
			"not (coalesce(e.title, '') ilike '%实习%')",
			"not (coalesce(e.title, '') not ilike '%实习%')",
			"not (coalesce(e.title, '') ilike '%实习%' and e.company = '运营')",
			"e.title is null or e.title not ilike '%实习%'",
			"not (e.title is null or e.title not ilike '%实习%')",
			"e.title is null or e.title <> e.company",
			"e.title is distinct from '运营'",
			"not (e.title is distinct from '运营')",
			"e.industries is null or not (e.industries && array['乙'])",
			"e.months is null or e.months not in (6, 9)",
			"not (e.months is null or e.months not in (6, 9) or e.title = '运营')",
		]) {
			const compiled = compilePredicate(await parsed({ where }, E), E);
			assert.ok(compiled.ok, where);
			const { rows } = await db.execute<{ differ: number; kinds: number }>(
				sql`${ROWS} select count(*) filter (where (${sql.raw(where)}) is distinct from (${compiled.sql}))::int as differ,
					count(distinct coalesce((${compiled.sql})::text, 'unknown'))::int as kinds from ${EXPERIENCES}`,
			);
			assert.equal(rows[0]?.differ, 0, where);
			assert.ok((rows[0]?.kinds ?? 0) >= 2, `${where} 的取值没有区分度`);
		}
	});

	test("随机写出的树，归一前后逐行一致", async () => {
		let seed = 20261221;
		const below = (n: number) => {
			seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
			return (seed >>> 8) % n;
		};
		const pick = <T>(items: readonly T[]): T => items[below(items.length)] as T;
		const on = () => below(2) === 0;
		const ops = ["=", "<>", ">="] as const;
		const leaf = (scope: typeof E | typeof P): Predicate => {
			const [text, other, int] =
				scope === E
					? ["title", "company", "months"]
					: ["school", "major", "graduation_year"];
			const col = pick([text, other]);
			const no = on();
			const blankToo = no && on() ? { includeNull: true as const } : {};
			const negated = no ? { negated: true as const, ...blankToo } : {};
			const kinds: Predicate[] = [
				{ kind: "null", col: pick([text, other, int]), isNull: on() },
				{ kind: "like", col, pattern: "%实习%", ...negated },
				{ kind: "regex", col, pattern: "运营|实习", ...negated },
				{
					kind: "in",
					col,
					values: ["运营", "产品"].slice(below(2)),
					...negated,
				},
				{
					kind: "compare",
					col,
					op: no ? "<>" : "=",
					value: on() ? "运营" : { ref: { col: other } },
					...blankToo,
				},
				{ kind: "compare", col: int, op: no ? "<>" : pick(ops), value: 6 },
				scope === E
					? {
							kind: "array",
							col: "industries",
							op: no ? "excludes" : pick(["overlap", "contains"]),
							values: ["甲", "乙"].slice(below(2)),
							...blankToo,
						}
					: {
							kind: "scale",
							col: "level_rank",
							op: no ? "<>" : pick(ops),
							value: "P6",
							...blankToo,
						},
			];
			return pick(kinds);
		};
		const tree = (scope: typeof E | typeof P, depth: number): Predicate => {
			if (depth === 0) return leaf(scope);
			const kind = pick(["and", "or", "or", "not", "leaf"] as const);
			if (kind === "leaf") return leaf(scope);
			if (kind === "not") return { kind, item: tree(scope, depth - 1) };
			return {
				kind,
				items: Array.from({ length: 2 + below(2) }, () =>
					tree(scope, depth - 1),
				),
			};
		};
		const blanks = (p: Predicate) =>
			JSON.stringify(p).split("includeNull").length;
		let folded = 0;
		for (const [scope, rows] of [
			[E, EXPERIENCES],
			[P, PEOPLE],
		] as const) {
			const trees = Array.from({ length: 200 }, () => tree(scope, 3));
			const checks = trees.map((raw) => {
				const tidy = canonical(raw);
				if (blanks(tidy) > blanks(raw)) folded++;
				assert.deepEqual(canonical(tidy), tidy);
				const [a, b] = [raw, tidy].map((p) => compilePredicate(p, scope));
				assert.ok(a?.ok && b?.ok, JSON.stringify(raw));
				return sql`count(*) filter (where (${a.sql}) is distinct from (${b.sql}))::int`;
			});
			const result = await db.execute<{ differ: number[] }>(
				sql`${ROWS} select array[${sql.join(checks, sql`, `)}] as differ from ${rows}`,
			);
			const differ = result.rows[0]?.differ ?? [];
			assert.equal(differ.length, trees.length);
			for (const [i, n] of differ.entries())
				assert.equal(n, 0, JSON.stringify(trees[i]));
		}
		assert.ok(folded > 0, "没有一棵树用到「没填，或者不是」的合并");
	});
});

test("不经过解析直接交来的树一样核对：没有的列、关联键、类型不对都不编译", () => {
	const refused: [Predicate, RegExp][] = [
		[
			{ kind: "compare", col: "name", op: "=", value: "合成" },
			/person 没有 name/,
		],
		[
			{ kind: "compare", col: "person_id", op: "=", value: "S1" },
			/person_id 只作关联键/,
		],
		[
			{ kind: "compare", col: "level_rank", op: ">=", value: "1 or true" },
			/是数字/,
		],
		[
			{
				kind: "compare",
				col: 'level_band" or true --',
				op: "=",
				value: "P6",
			},
			/没有/,
		],
		[
			{
				kind: "exists",
				relation: "rating",
				where: { kind: "compare", col: "name", op: "=", value: "x", up: 1 },
			},
			/person 没有 name/,
		],
	];
	for (const [tree, reason] of refused) {
		const result = compilePredicate(tree, P);
		assert.equal(result.ok, false);
		assert.match(result.ok ? "" : result.problem, reason);
	}
});
