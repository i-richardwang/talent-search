import { localDate } from "#/lib/format";
import { type PersonRole, roleOf, STATUS_FIELD } from "#/lib/person-status";
import type { MemberStage } from "#/lib/sourcing-list";
import { RESULT_MAX } from "#/search/weights";
/** 跨多组筛选勾选时，一次操作允许的人员数。 */
export const EXPORT_MAX = RESULT_MAX * 10;
export const EXPORT_LIMIT_HINT = `单次最多导出 ${EXPORT_MAX} 人，请缩小筛选范围`;

export type ExportRow = PersonRole & {
	personId: string;
	accessKey: string;
	rank: number;
	empId: string | null;
	name: string;
	touchIntent: string;
	lastTouchedAt: string | null;
	nextFollowUpAt: string | null;
	stage?: MemberStage;
	ownerName?: string;
	note?: string;
	evidence: (string | null)[];
};

type Column = {
	name: string;
	cell: (row: ExportRow) => string | number | null;
};

/**
 * 名单导出的列：列名和每一格的取法只在这里写一次，导出对话框列出的就是这些名字。
 * 「部门 / 岗位 / 职级 / 最近公司」按人才类型取（`roleOf`）；外部候选人的意向与日期、
 * 阶段、跟进人和清单备注，要导出的人里有这一项时才有这一列。
 */
function columnsOf(rows: readonly ExportRow[]): Column[] {
	const when = (on: boolean, ...columns: Column[]) => (on ? columns : []);
	return [
		{ name: "序号", cell: (r) => r.rank },
		{ name: "工号", cell: (r) => r.empId },
		{ name: "姓名", cell: (r) => r.name },
		{ name: "部门", cell: (r) => roleOf(r).dept || null },
		{ name: "岗位", cell: (r) => roleOf(r).title || null },
		{ name: "职级", cell: (r) => roleOf(r).level || null },
		{ name: STATUS_FIELD.talentType, cell: (r) => r.talentType },
		{ name: "最近公司", cell: (r) => roleOf(r).company || null },
		...when(
			rows.some((r) => r.talentType === "外部候选人"),
			{ name: STATUS_FIELD.intent, cell: (r) => r.touchIntent || null },
			{ name: STATUS_FIELD.lastTouched, cell: (r) => r.lastTouchedAt ?? null },
			{
				name: STATUS_FIELD.nextFollowUp,
				cell: (r) => r.nextFollowUpAt ?? null,
			},
		),
		...when(
			rows.some((r) => r.stage !== undefined),
			{ name: STATUS_FIELD.stage, cell: (r) => r.stage || null },
		),
		...when(
			rows.some((r) => r.ownerName !== undefined),
			{ name: STATUS_FIELD.owner, cell: (r) => r.ownerName || null },
		),
		...when(
			rows.some((r) => r.note !== undefined),
			{ name: STATUS_FIELD.memberNote, cell: (r) => r.note || null },
		),
	];
}

export function exportColumns(rows: readonly ExportRow[]) {
	return columnsOf(rows).map((column) => column.name);
}

export async function downloadRoster(
	rows: ExportRow[],
	names: string[],
	evidence: boolean,
	prefix?: string,
) {
	download(exportName(prefix), await exportWorkbook(rows, names, evidence));
}

/** XLSX 显式保留文本类型；工号、原文和条件都不参与公式或数字推断。 */
export async function exportWorkbook(
	picks: ExportRow[],
	names: string[],
	evidence: boolean,
): Promise<Blob> {
	const { default: writeExcelFile } = await import(
		"write-excel-file/universal"
	);
	const columns = columnsOf(picks);
	const head = [
		...columns.map((column) => column.name),
		...(evidence ? names : []),
	];
	const rows = picks.map((p) => [
		...columns.map((column) => column.cell(p)),
		...(evidence ? names.map((_, i) => p.evidence[i] ?? null) : []),
	]);
	return writeExcelFile([head, ...rows], { sheet: "人才名单" }).toBlob();
}

export function exportName(prefix = "人才搜索", now = new Date()) {
	const name =
		prefix
			.replace(/[\\/:*?"<>|]+/g, " ")
			.replace(/\p{Cc}+/gu, " ")
			.replace(/\s+/g, " ")
			.trim() || "人才搜索";
	return `${name}-${localDate(now)}.xlsx`;
}

function download(name: string, file: Blob) {
	const url = URL.createObjectURL(file);
	const link = document.createElement("a");
	link.href = url;
	link.download = name;
	link.click();
	URL.revokeObjectURL(url);
}
