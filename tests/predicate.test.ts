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
