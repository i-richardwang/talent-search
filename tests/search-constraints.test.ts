import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { sql } from "drizzle-orm";
import { hrisSourceOf, seed, setup, violates } from "./fixture";

const teardown = await setup();
after(teardown);

const { db } = await import("#/platform/db");
const SOURCE = sql.raw(hrisSourceOf("'C001'"));

before(async () => {
	await seed([
		{
			personId: "C001",
			name: "约束用例",
			segments: [{ title: "深潜考据", months: 12 }],
		},
	]);
});

describe("检索数据约束", () => {
	test("待业标记属于内容身份，其他原始字段相同也区分两段", async () => {
		const { rows } = await db.execute<{ content_key: string }>(sql`
			insert into experience (source_id, person_id, kind, unemployed, start_date, title, months)
			values (${SOURCE}, 'C001', 'external', false, '2019-01-01', '相同原始字段', 12),
				(${SOURCE}, 'C001', 'external', true, '2019-01-01', '相同原始字段', 12)
			returning content_key`);
		assert.equal(new Set(rows.map((row) => row.content_key)).size, 2);
	});

	test("待业只能属于外部经历", async () => {
		await assert.rejects(
			db.execute(sql`
			insert into experience (source_id, person_id, kind, unemployed, start_date, months)
			values (${SOURCE}, 'C001', 'internal', true, '2018-01-01', 12)`),
			violates("experience_unemployed_external"),
		);
	});

	const insert = (
		kind: string,
		start: string,
		end: string | null,
		months: number,
	) =>
		db.execute(sql`
			insert into experience (source_id, person_id, kind, start_date, end_date, months)
			values (${SOURCE}, 'C001', ${kind}, ${start}, ${end}, ${months})`);
	test("经历来源只能是公司内或外部", async () => {
		await assert.rejects(
			insert("contractor", "2020-01-01", null, 1),
			violates("experience_kind_valid"),
		);
	});

	test("经历时长必须为正数", async () => {
		await assert.rejects(
			insert("internal", "2020-01-01", null, 0),
			violates("experience_months_positive"),
		);
	});

	test("结束日期不能早于开始日期", async () => {
		await assert.rejects(
			insert("external", "2020-02-01", "2020-01-01", 1),
			violates("experience_dates_ordered"),
		);
	});

	test("经历必须挂在一份资料下，且与资料是同一个人", async () => {
		await assert.rejects(
			db.execute(sql`
				insert into experience (source_id, person_id, kind, start_date, months)
				values (${SOURCE}, '不存在', 'internal', '2020-01-01', 1)`),
			violates("experience_source"),
		);
	});

	test("同一份资料里内容相同的经历只存一段", async () => {
		const same = () =>
			db.execute(sql`
				insert into experience (source_id, person_id, kind, start_date, title, months)
				values (${SOURCE}, 'C001', 'external', '2017-01-01', '重复内容', 12)`);
		await same();
		await assert.rejects(same(), violates("experience_source_content"));
	});

	test("写入前算出的内容键与库里生成的逐字节一致", async () => {
		const { experienceContentKey } = await import("#/platform/db/content-key");
		const varied = [
			{
				experienceType: "work",
				company: "北辰数据",
				title: "数据工程师",
				description: "负责离线数仓\n第二行 with ASCII、全角，和 emoji 🚀",
				startDate: "2019-03-01",
				endDate: "2021-08-31",
			},
			{
				experienceType: "internship",
				company: "",
				title: "",
				description: "",
				startDate: "1969-12-31",
				endDate: null,
			},
			{
				experienceType: "project",
				company: 'O\'Neil & 合伙人 \\ "引号"',
				title: "A\tB",
				description: "100% $1 {x}",
				startDate: "2024-02-29",
				endDate: "2024-02-29",
			},
		];
		for (const one of varied) {
			const {
				rows: [stored],
			} = await db.execute<{ content_key: string }>(sql`
				insert into experience (source_id, person_id, kind, experience_type, company, title, description, start_date, end_date, months)
				values (${SOURCE}, 'C001', 'external', ${one.experienceType}, ${one.company}, ${one.title}, ${one.description},
					${one.startDate}, ${one.endDate}, 1)
				returning content_key`);
			assert.equal(
				experienceContentKey({ personId: "C001", ...one }),
				stored?.content_key,
				one.experienceType,
			);
		}
	});

	test("说法的 route 只能是已知的几类", async () => {
		await assert.rejects(
			db.execute(sql`
				insert into experience_phrase (experience_id, route, phrase_id)
				values (1, 'org', (select min(id) from phrase))`),
			violates("experience_phrase_route_valid_8"),
		);
	});

	test("投入档只能是三档之一", async () => {
		await assert.rejects(
			db.execute(sql`
				update experience_phrase set engagement = '负责建设'
				where (experience_id, route, phrase_id) in
					(select experience_id, route, phrase_id from experience_phrase limit 1)`),
			violates("experience_phrase_engagement_valid_1"),
		);
	});

	test("同一串字只存一次：说法表按原文的摘要唯一", async () => {
		await assert.rejects(
			db.execute(sql`
				insert into phrase (text) select text from phrase limit 1`),
			violates("phrase_text_key_unique"),
		);
	});
});
