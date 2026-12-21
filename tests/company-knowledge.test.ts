import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { Resume } from "#/kernel/resume";
import { PUBLIC_RANGE } from "#/kernel/visibility";
import {
	addEmployee,
	answerResume,
	hrisSourceOf,
	OWNER,
	setup,
} from "./fixture";
import { pdf } from "./synthetic-pdf";

const stop = await setup({ corpusWriter: true });
const dir = await mkdtemp(join(tmpdir(), "talent-knowledge-"));
process.env.TALENT_FILES_DIR = dir;
after(async () => {
	await stop();
	await rm(dir, { recursive: true, force: true });
});
const { pool } = await import("#/platform/db");
const { catalogSchema } = await import("#/platform/db/catalog-schema");
const { withReadSnapshot } = await import("#/platform/db/snapshot");
const api = await import("#/capabilities/pool/talent-import");
const { parseResume } = await import("#/agents/ingestion/resume-parser");
const { runTask } = await import("#/agents/corpus/tasks");
const { personDetail } = await import("#/capabilities/people/data");

const SAMPLE = "src/capabilities/corpus/sources/sample";
const sync = async (part?: "knowledge") => {
	const task = await runTask("sync", { trigger: "cli", wait: true, part });
	assert.equal(task?.failure, null);
};
const known = async () => ({
	companies: (
		await pool.query<{ name: string }>("select name from company order by 1")
	).rows.map((row) => row.name),
	aliases: new Map(
		(
			await pool.query<{ raw_name: string; company: string }>(
				"select raw_name, company from company_alias",
			)
		).rows.map((row) => [row.raw_name, row.company]),
	),
	industries: (await pool.query("select from industry")).rowCount,
});
const declaredCompanies = async (directory: string) =>
	(await readFile(join(directory, "companies.csv"), "utf8"))
		.trim()
		.split("\n")
		.slice(1)
		.map((line) => line.split(",")[0] ?? "")
		.sort();

/** 外部人才库候选人的经历在检索目录里对到的公司知识。 */
const enriched = (personId: string) =>
	withReadSnapshot("all", async (client) => {
		const { rows } = await client.query<{
			company: string;
			company_name: string | null;
			industries: string[] | null;
			company_circles: string[] | null;
		}>(
			`select company, company_name, industries, company_circles
			 from "${catalogSchema()}".experience where person_id=$1 order by start_date`,
			[personId],
		);
		return rows;
	});

const resume: Resume = {
	name: "合成候选人乙",
	school: "合成学校",
	education: "本科",
	contacts: { phone: "", email: "", wechat: "" },
	experiences: [
		{
			company: "恒言咨询",
			title: "顾问",
			description: "负责合成客户的流程梳理。",
			start: "2016-01",
			end: "2018-12",
		},
		{
			company: "澜图信息",
			title: "产品经理",
			description: "负责合成产品的规划。",
			start: "2019-01",
			end: "2020-12",
		},
		{
			company: "CHANGFENG Soft",
			title: "工程师",
			description: "负责合成系统的研发。",
			start: "2021-01",
			end: "2022-12",
		},
	],
};

test("只同步知识不清空公司知识，声明的公司与别名全部保留并跟着数据源更新", async () => {
	await sync();
	const declared = await declaredCompanies(SAMPLE);
	const full = await known();
	assert.deepEqual(full.companies, declared);
	for (const name of declared) assert.equal(full.aliases.get(name), name);
	assert.equal(full.aliases.get("澜图信息"), "澜图信息技术有限公司");
	assert.ok((full.industries ?? 0) > 0);

	await sync("knowledge");
	const kept = await known();
	assert.deepEqual(kept.companies, full.companies);
	assert.deepEqual([...kept.aliases].sort(), [...full.aliases].sort());
	assert.equal(kept.industries, full.industries);

	const updated = join(dir, "knowledge-updated");
	await cp(SAMPLE, updated, { recursive: true });
	const append = async (file: string, line: string) =>
		writeFile(
			join(updated, file),
			`${(await readFile(join(updated, file), "utf8")).trimEnd()}\n${line}\n`,
		);
	await append("companies.csv", "合成新声明公司,合成新声明集团");
	await append("company_aliases.csv", "长风软件有限公司,长风软件");
	await append("company_aliases.csv", "Changfeng Soft,长风软件");
	const current = process.env.TALENT_CSV_DIR;
	process.env.TALENT_CSV_DIR = updated;
	try {
		await sync("knowledge");
		const next = await known();
		assert.deepEqual(next.companies, [...declared, "合成新声明公司"].sort());
		assert.equal(next.aliases.get("合成新声明公司"), "合成新声明公司");
		assert.equal(next.aliases.get("长风软件有限公司"), "长风软件");
		for (const [raw, company] of full.aliases)
			assert.equal(next.aliases.get(raw), company);
	} finally {
		process.env.TALENT_CSV_DIR = current ?? "";
	}
});

test("外部人才库候选人的经历按声明的公司名、别名对上公司、行业与组合", async () => {
	const updated = join(dir, "knowledge-updated");
	const current = process.env.TALENT_CSV_DIR;
	process.env.TALENT_CSV_DIR = updated;
	try {
		answerResume(resume);
		const id = await api.uploadResume(
			OWNER,
			PUBLIC_RANGE,
			"合成.pdf",
			pdf("Synthetic knowledge resume"),
		);
		await api.processNextResume(parseResume);
		const {
			rows: [imported],
		} = await pool.query<{ person_id: string }>(
			"select person_id from resume_import where id=$1",
			[id],
		);
		assert.ok(imported?.person_id);
		const before = await enriched(imported.person_id);
		assert.deepEqual(
			before.map((row) => [row.company, row.company_name]),
			[
				["恒言咨询", "恒言咨询"],
				["澜图信息", "澜图信息技术有限公司"],
				// 大小写不同的写法不必等下一次同步，检索目录当场按同一套规则对上。
				["CHANGFENG Soft", "长风软件"],
			],
		);
		assert.ok(before[2]?.industries?.includes("金融科技"));
		// 详情页与检索目录用同一套规则，搜得到的行业在详情里也看得到。
		const detail = await personDetail("all", imported.person_id);
		assert.deepEqual(
			detail?.timeline.map((segment) => segment.mainIndustries.length > 0),
			[true, true, true],
		);
		assert.deepEqual(before[0]?.company_circles, ["三大咨询"]);
		assert.ok(before[0]?.industries?.includes("咨询"));
		assert.ok(before[1]?.industries?.includes("云与企业软件"));

		await sync("knowledge");
		const after = await enriched(imported.person_id);
		assert.deepEqual(
			after.map((row) => row.company_name),
			["恒言咨询", "澜图信息技术有限公司", "长风软件"],
		);
		assert.ok(after[2]?.industries?.includes("金融科技"));
	} finally {
		process.env.TALENT_CSV_DIR = current ?? "";
	}
});

test("公司写法原样相等优先；只差大小写和首尾空白的，唯一对到一家才算，一段经历始终只出一行", async () => {
	await pool.query(
		`insert into company (name, group_name, industries, main_industries, circles)
		 select name, name, '{}', '{}', '{}' from unnest($1::text[]) as name`,
		[["合成甲公司", "合成乙公司"]],
	);
	await pool.query(
		`insert into company_alias (raw_name, company)
		 select * from unnest($1::text[], $2::text[])`,
		[
			["合成甲公司", "Hecheng AB", "HECHENG AB", "合成甲", "合成甲 "],
			["合成甲公司", "合成甲公司", "合成乙公司", "合成甲公司", "合成甲公司"],
		],
	);
	await addEmployee({ personId: "spelling-1", name: "合成候选人丙" });
	const spellings = [
		"Hecheng AB",
		"HECHENG AB",
		" hecheng ab ",
		"  合成甲公司 ",
		"合成甲",
		"没登记过的公司",
	];
	await pool.query(
		`insert into experience (source_id, person_id, kind, start_date, end_date, company, months)
		 select ${hrisSourceOf("'spelling-1'")}, 'spelling-1', 'external', make_date(2010 + at::int, 1, 1), make_date(2010 + at::int, 12, 31), company, 12
		 from unnest($1::text[]) with ordinality as s(company, at)`,
		[spellings],
	);
	assert.deepEqual(
		(await enriched("spelling-1")).map((row) => [
			row.company,
			row.company_name,
		]),
		[
			["Hecheng AB", "合成甲公司"],
			["HECHENG AB", "合成乙公司"],
			// 两种登记写法各对一家，哪家都不算。
			[" hecheng ab ", null],
			["  合成甲公司 ", "合成甲公司"],
			// 同一家登记了几种只差空白的写法，不会把一段经历连成几行。
			["合成甲", "合成甲公司"],
			["没登记过的公司", null],
		],
	);
});
