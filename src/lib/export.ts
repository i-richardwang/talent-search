import { localDate } from "#/lib/format";
export type ExportRow = {
	personId: string;
	accessKey: string;
	rank: number;
	empId: string | null;
	name: string;
	dept: string | null;
	title: string | null;
	level: string | null;
	talentType: string;
	recentCompany: string;
	intent?: string;
	touched?: string | null;
	follow?: string | null;
	note?: string;
	evidence: (string | null)[];
};
export function exportColumns(rows: ExportRow[]) {
	return [
		...FIXED,
		...(rows.some((r) => r.talentType === "外部候选人")
			? ["求职状态", "最近联系", "下次跟进"]
			: []),
		...(rows.some((r) => r.note !== undefined) ? ["个人备注"] : []),
	];
}
export async function downloadRoster(
	rows: ExportRow[],
	names: string[],
	evidence: boolean,
) {
	download(exportName(), await exportWorkbook(rows, names, evidence));
}

/** 名单与匹配证据的唯一导出列定义，导出对话框共用这些名字。 */
const FIXED = [
	"序号",
	"工号",
	"姓名",
	"部门",
	"岗位",
	"职级",
	"人才类型",
	"最近公司",
] as const;

/** XLSX 显式保留文本类型；工号、原文和条件都不参与公式或数字推断。 */
export async function exportWorkbook(
	picks: ExportRow[],
	names: string[],
	evidence: boolean,
): Promise<Blob> {
	const { default: writeExcelFile } = await import(
		"write-excel-file/universal"
	);
	const head = [...exportColumns(picks), ...(evidence ? names : [])];
	const external = picks.some((r) => r.talentType === "外部候选人");
	const notes = picks.some((r) => r.note !== undefined);
	const rows = picks.map((p) => [
		p.rank,
		p.empId,
		p.name,
		p.dept,
		p.title,
		p.level,
		p.talentType,
		p.recentCompany || null,
		...(external
			? [p.intent || null, p.touched ?? null, p.follow ?? null]
			: []),
		...(notes ? [p.note || null] : []),
		...(evidence ? names.map((_, i) => p.evidence[i] ?? null) : []),
	]);
	return writeExcelFile([head, ...rows], { sheet: "人才名单" }).toBlob();
}

export function exportName(now = new Date()) {
	return `人才搜索-${localDate(now)}.xlsx`;
}

function download(name: string, file: Blob) {
	const url = URL.createObjectURL(file);
	const link = document.createElement("a");
	link.href = url;
	link.download = name;
	link.click();
	URL.revokeObjectURL(url);
}
