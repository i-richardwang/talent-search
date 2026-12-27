/**
 * 内置参考数据源：读取 `TALENT_CSV_DIR` 目录下的契约 CSV（未配置时使用仓库合成样例）。
 * 列定义与校验规则见 `src/capabilities/corpus/contract.ts`。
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
	signal?: AbortSignal,
): Promise<SourceData> {
	signal?.throwIfAborted();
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

	signal?.throwIfAborted();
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
