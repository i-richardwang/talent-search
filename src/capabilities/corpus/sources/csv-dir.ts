/**
 * 参考数据源：目录内的 5 个必选 CSV、3 个可选记录 CSV 与 5 个可选公司知识 CSV，
 * 列名对应 `src/capabilities/corpus/contract.ts` 契约。未配置 `TALENT_CSV_DIR` 时读取仓库内置合成样例。
 *
 *     <TALENT_CSV_DIR>/
 *       employees.csv    emp_id,name,hire_date,education_level,school,school_tier,
 *                        overseas_educated,recruitment[,phone,email,linked_person_id]
 *       assignments.csv  emp_id,start_date,end_date,department,department_path,title,level,
 *                        seq_l1,seq_l2,seq_l3[,segment_key]
 *       external.csv     emp_id,start_date,end_date,company,title,description,
 *                        company_tag,nature,unemployed
 *       levels.csv       level,band,rank
 *       sequences.csv    seq_l1,seq_l2
 *       streams.csv      stream,kind,label,period,notes                        （可选）
 *       scales.csv       stream,value,rank                                     （可选）
 *       records.csv      emp_id,stream,period_start,period_end,value,recorded_at（可选）
 *       industries.csv          name,parent                                    （可选）
 *       companies.csv           name,group_name                                （可选）
 *       company_industries.csv  company,industry,main                          （可选）
 *       company_circles.csv     company,circle                                 （可选）
 *       company_aliases.csv     raw_name,company                               （可选）
 *
 * 格式约定：
 * - 可选文件缺失视为空表；声明评级流（rating）时须提供 scales.csv。
 * - 日期为 YYYY-MM-DD，留空表示「至今」或未知；education_level 取 EDUCATION_LADDER 之一；rank 为整数。
 * - 布尔列（unemployed、main、overseas_educated）接受 true/1/Y/yes/是 与 false/0/N/no/否；
 *   留空时 unemployed、main 按 false 处理，overseas_educated 保留为未知（null）。
 * - assignments.csv 缺 segment_key 列时自动按「department|title」生成；显式留空则不做相邻段合并。
 */

import { access, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parse } from "csv-parse/sync";
import {
	type RawRow,
	type SourceData,
	type SyncPart,
	sourceData,
} from "#/capabilities/corpus/contract";
import type { Report } from "#/capabilities/corpus/report";

const SAMPLE_DIR = "src/capabilities/corpus/sources/sample";

const TRUE_VALUES = new Set(["true", "1", "y", "yes", "是"]);
const FALSE_VALUES = new Set(["false", "0", "n", "no", "否"]);

async function read(directory: string, name: string): Promise<RawRow[]> {
	const path = join(directory, name);
	let text: string;
	try {
		text = await readFile(path, "utf8");
	} catch (cause) {
		throw new Error(`源文件缺失：${path}`, { cause });
	}
	return parse(text, {
		columns: (header: string[]) => {
			const columns = header.map((column) => column.trim());
			const seen = new Set<string>();
			for (const column of columns) {
				if (seen.has(column))
					throw new Error(`源文件 ${name} 有重复列名：${column}`);
				seen.add(column);
			}
			return columns;
		},
		bom: true,
		skip_empty_lines: true,
	});
}

async function readOptional(directory: string, name: string) {
	try {
		await access(join(directory, name));
	} catch {
		return [];
	}
	return read(directory, name);
}

// 缺列与非法字面量保持原样，交由 sourceData 统一报错。
function toFlag(row: RawRow, column: string): void {
	if (!Object.hasOwn(row, column)) return;
	const value = trimmed(row, column).toLowerCase();
	if (TRUE_VALUES.has(value)) row[column] = true;
	else if (FALSE_VALUES.has(value)) row[column] = false;
	else if (!value) row[column] = null;
}

function trimmed(row: RawRow, column: string): string {
	const value = row[column];
	return typeof value === "string" ? value.trim() : "";
}

export async function extract(
	report: Report,
	part: SyncPart = "all",
): Promise<SourceData> {
	const configured = process.env.TALENT_CSV_DIR?.trim();
	if (!configured) report("  未配置 TALENT_CSV_DIR，读取仓库自带的合成样例");
	const directory = resolve(configured || SAMPLE_DIR);
	report(`  源目录 ${directory}`);

	const [
		employees,
		assignments,
		external,
		levels,
		sequences,
		streams,
		scales,
		records,
		industries,
		companies,
		companyIndustries,
		companyCircles,
		companyAliases,
	] = await Promise.all([
		part === "knowledge" ? [] : read(directory, "employees.csv"),
		part === "knowledge" ? [] : read(directory, "assignments.csv"),
		part === "knowledge" ? [] : read(directory, "external.csv"),
		part === "knowledge" ? [] : read(directory, "levels.csv"),
		part === "people" ? [] : read(directory, "sequences.csv"),
		part === "knowledge" ? [] : readOptional(directory, "streams.csv"),
		part === "knowledge" ? [] : readOptional(directory, "scales.csv"),
		part === "knowledge" ? [] : readOptional(directory, "records.csv"),
		part === "people" ? [] : readOptional(directory, "industries.csv"),
		part === "people" ? [] : readOptional(directory, "companies.csv"),
		part === "people" ? [] : readOptional(directory, "company_industries.csv"),
		part === "people" ? [] : readOptional(directory, "company_circles.csv"),
		part === "people" ? [] : readOptional(directory, "company_aliases.csv"),
	]);

	for (const row of assignments)
		if (!Object.hasOwn(row, "segment_key"))
			row.segment_key = `${trimmed(row, "department")}|${trimmed(row, "title")}`;

	for (const row of external) toFlag(row, "unemployed");
	for (const row of employees) toFlag(row, "overseas_educated");
	for (const row of companyIndustries) toFlag(row, "main");

	return sourceData({
		employees,
		assignments,
		external,
		levels,
		sequences,
		streams,
		scales,
		records,
		industries,
		companies,
		companyIndustries,
		companyCircles,
		companyAliases,
	});
}
