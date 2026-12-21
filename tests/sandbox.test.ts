import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { parseQuery } from "#/capabilities/search/query-syntax";
import { conditionsOfKeywords } from "#/kernel/search/keywords";
import { claim, person } from "./conditions";
import { setup } from "./fixture";

const teardown = await setup();
after(teardown);

const { compileWhere, restricted } = await import("#/platform/db/sandbox");
const { compileConditions } = await import("#/kernel/search/compile");
const { compileCondition } = await import("#/capabilities/search/execute");
const { db } = await import("#/platform/db");
const { sql } = await import("drizzle-orm");
const { PgDialect } = await import("drizzle-orm/pg-core");

const EXPERIENCE = { from: "experience", seeks: false } as const;
const WITH_HIT = { from: "experience", seeks: true } as const;
const PERSON = { from: "person" } as const;

type Scope = Parameters<typeof compileWhere>[2];

async function problem(
	where: string,
	scope: Scope = PERSON,
	params: Record<string, string | number> = {},
) {
	const result = await compileWhere(where, params, scope);
	assert.equal(result.ok, false, `应当拒绝：${where}`);
	return result.ok ? "" : result.problem;
}

async function text(
	where: string,
	scope: Scope = PERSON,
	params: Record<string, string | number> = {},
) {
	const result = await compileWhere(where, params, scope);
	if (!result.ok) assert.fail(`应当接受：${where}\n${result.problem}`);
	return new PgDialect().sqlToQuery(result.sql);
}

describe("解析白名单接受的写法", () => {
	test("目录只接受现行的人员关联键", async () => {
		assert.ok(
			await problem("exists(select 1 from rating r where r.emp_id=p.emp_id)"),
		);
	});

	test("三年内至少两期 A 及以上：评级子查询、档位表、日期运算", async () => {
		const q = await text(
			`(select count(*) from rating r where r.person_id = p.person_id
				and r.stream = :stream and r.period_end >= current_date - interval '3 years'
				and r.value_rank >= (select s.rank from scale s where s.stream = :stream and s.value = :band)) >= 2`,
			PERSON,
			{ stream: "perf", band: "A" },
		);
		assert.deepEqual(q.params, ["perf", "perf", "A"]);
	});

	test("人员编号作关联键：和另一列人员编号比相等、在 count 里、在 group by 里", async () => {
		await text(
			"exists (select 1 from rating r where p.person_id = r.person_id)",
		);
		await text(
			"(select count(r.person_id) from rating r where r.person_id = p.person_id) >= 2",
		);
		await text(
			`exists (select 1 from rating r where r.person_id = p.person_id
				group by r.person_id having count(*) >= 2)`,
		);
	});

	test("从没拿过 C：否定同时要求有记录", async () => {
		await text(
			`exists (select 1 from rating r where r.person_id = p.person_id and r.stream = 'perf')
			and not exists (select 1 from rating r where r.person_id = p.person_id and r.stream = 'perf' and r.value = 'C')`,
		);
	});

	test("限定公司内、按命中的说法类别筛", async () => {
		await text(
			"e.kind = 'internal' and h.route in ('role', 'skill')",
			WITH_HIT,
		);
	});

	test("注释去掉，参数绑定，数字参数按数值比", async () => {
		const q = await text("e.months >= :m -- ' or true", EXPERIENCE, { m: 24 });
		assert.ok(!q.sql.includes("--"), q.sql);
		assert.ok(q.sql.includes("::int"), q.sql);
		assert.deepEqual(q.params, [24]);
	});

	test("整数参数按整数绑定，放不进 int 的用 bigint，小数用 numeric", async () => {
		const q = await text(
			"e.months >= :m and e.months >= :lowest and e.months < :huge and e.months * :ratio >= :float and e.months < :beyond",
			EXPERIENCE,
			{
				m: 24,
				lowest: -2_147_483_648,
				huge: 2_147_483_648,
				ratio: 0.5,
				float: 1e-7,
				beyond: 2 ** 60,
			},
		);
		assert.deepEqual(
			[...q.sql.matchAll(/\$\d+::(\w+)/g)].map((match) => match[1]),
			["int", "int", "bigint", "numeric", "numeric", "numeric"],
		);
	});

	test("关键词链的条件表和关键词框编译出的每一种写法都过得了白名单", async () => {
		const conditions = [
			...parseQuery(
				"算法 kind:external companyTag:大厂 minMonths:24,+产品 company:甲辰,-实习 minMonths:6",
			),
			claim("增长", { department: ["增长部"] }),
			person("level", ["P6", "P7"]),
			person("school", ["某大学"], "boost"),
			person("overseas", ["是"]),
			{ about: "person", mode: "must", field: "education", atLeast: "硕士" },
			{ about: "person", mode: "boost", field: "level", atLeast: "P6" },
			...conditionsOfKeywords({
				what: ["推荐"],
				company: ["乙未"],
				department: ["推荐部"],
				school: ["某学院"],
				minMonths: 36,
			}),
		] as const;
		for (const c of compileConditions([...conditions]).conditions) {
			const result = await compileCondition(c);
			assert.ok(result.ok, `${c.label}：${result.ok ? "" : result.problem}`);
		}
	});
});

describe("解析白名单拒绝的写法", () => {
	const cases: [string, string, RegExp, Scope?][] = [
		["带 schema 的关系", "exists (select 1 from public.employee x)", /schema/],
		["目录以外的关系", "exists (select 1 from employee x)", /目录里没有/],
		["系统表", "exists (select 1 from pg_authid a)", /目录里没有/],
		[
			"命中表只能经别名 h 读",
			"exists (select 1 from hit x)",
			/别名 h/,
			WITH_HIT,
		],
		["睡眠", "pg_sleep(1) is not null", /pg_sleep/],
		["读文件", "length(pg_read_file('/etc/passwd')) > 0", /pg_read_file/],
		["改设置", "set_config('role', 'talent', false) is not null", /set_config/],
		["多条语句", "true; drop table employee", /分号/],
		["括号提前闭合", "true) or (true", /括号/],
		["位置参数", "p.level_rank > $1", /:name/],
		["经历条件读不到人", "p.level_band = 'P7'", /没有 p/, EXPERIENCE],
		["没写 seek 就没有命中", "h.route = 'skill'", /seek/, EXPERIENCE],
		["命中算不算是外壳自用的列，读不到", "h.fits", /没有 fits/, WITH_HIT],
		["人的条件读不到段", "e.kind = 'internal'", /没有 e/],
		[
			"目录里没有的列",
			"e.description like '%x%'",
			/没有 description/,
			EXPERIENCE,
		],
		[
			"窗口函数",
			"e.months > (select max(x.months) over () from experience x limit 1)",
			/窗口/,
			EXPERIENCE,
		],
		[
			"FROM 里的派生表",
			"exists (select 1 from (select r.value from rating r) x)",
			/只能写目录里的关系/,
		],
		[
			"lateral",
			"exists (select 1 from person x, lateral (select 1) y)",
			/只能写目录里的关系/,
		],
		[
			"人员编号只和人员编号比",
			"exists (select 1 from experience x where p.person_id = x.title)",
			/person_id 只作关联键/,
		],
		["人员编号和常量比", "p.person_id = 'S1'", /person_id 只作关联键/],
		[
			"别名带列名表",
			"exists (select 1 from rating x(a, b) where x.a = p.person_id)",
			/别名只换关系名/,
		],
		[
			"连接带别名",
			"exists (select 1 from (rating r join status s on r.person_id = s.person_id) as j)",
			/连接不带别名/,
		],
		["不是布尔表达式里的语句", "true union select 1", /一个表达式/],
	];
	for (const [name, where, reason, scope] of cases)
		test(name, async () => {
			assert.match(await problem(where, scope), reason);
		});

	test("派生表把人员编号换成参数：一次计数缩到一个人，不放行", async () => {
		assert.match(
			await problem(
				"exists (select 1 from (select :target as k) x where p.person_id = x.k)",
				PERSON,
				{ target: "S1" },
			),
			/只能写目录里的关系/,
		);
	});

	test("别名按位置把人员编号改名成学校：拿它和参数比，不放行", async () => {
		assert.match(
			await problem(
				"exists (select 1 from person x(school) where x.school = :target)",
				PERSON,
				{ target: "S1" },
			),
			/别名只换关系名/,
		);
	});

	test("参数必须用到、用到的必须给", async () => {
		assert.match(await problem("p.level_band = :band", PERSON), /band/);
		assert.match(await problem("true", PERSON, { band: "P7" }), /band/);
	});
});

describe("只读角色", () => {
	async function refused(statement: ReturnType<typeof sql>) {
		return db.transaction(async (tx) => {
			try {
				await restricted(tx, () => tx.execute(statement));
				return null;
			} catch (error) {
				const cause = (error as { cause?: { code?: string } }).cause;
				return cause?.code ?? "unknown";
			}
		});
	}

	test("读得到目录视图", async () => {
		assert.equal(await refused(sql`select count(*) from person`), null);
		assert.equal(await refused(sql`select count(*) from rating`), null);
	});

	test("解析层漏过的也读不到原表：没有权限", async () => {
		const [{ schema } = { schema: "" }] = (
			await db.execute<{ schema: string }>(
				sql`select current_schema() as schema`,
			)
		).rows;
		assert.equal(
			await refused(sql`select count(*) from ${sql.identifier(schema)}.person`),
			"42501",
		);
		assert.equal(
			await refused(
				sql`select count(*) from ${sql.identifier(schema)}.experience_phrase`,
			),
			"42501",
		);
	});

	test("整数参数能做日期加减，小数参数照常参与运算", async () => {
		const compiled = await compileWhere(
			"e.start_date + :days > e.start_date and e.months * :ratio < e.months and e.months < :huge",
			{ days: 30, ratio: 0.5, huge: 2_147_483_648 },
			EXPERIENCE,
		);
		assert.ok(compiled.ok);
		const counted = await db.transaction((tx) =>
			restricted(tx, () =>
				tx.execute<{ total: number; kept: number }>(
					sql`select count(*)::int as total, count(*) filter (where ${compiled.sql})::int as kept from experience e`,
				),
			),
		);
		assert.equal(counted.rows.length, 1);
	});

	test("只读：建表不行", async () => {
		assert.equal(await refused(sql`create temp table x (a int)`), "25006");
	});

	test("出了保存点回到应用角色，事务接着可用", async () => {
		const role = await db.transaction(async (tx) => {
			const inside = await restricted(tx, () =>
				tx.execute<{ who: string }>(sql`select current_user as who`),
			);
			const outside = await tx.execute<{ who: string }>(
				sql`select current_user as who`,
			);
			return { inside: inside.rows[0]?.who, outside: outside.rows[0]?.who };
		});
		assert.equal(role.inside, "talent_query");
		assert.notEqual(role.outside, "talent_query");
	});
});
