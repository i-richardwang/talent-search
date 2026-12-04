export const EDUCATION_LADDER = [
	"高中及以下",
	"大专",
	"本科",
	"硕士",
	"博士",
] as const;

export function educationRank(education: string) {
	const index = (EDUCATION_LADDER as readonly string[]).indexOf(education);
	return index < 0 ? null : index + 1;
}

/** school、school_tier、overseas_educated 均对应最高学历；overseas_educated 为 null 表示未知。 */
const EMPLOYEE_COLUMNS = [
	"emp_id",
	"name",
	"hire_date",
	"education_level",
	"school",
	"school_tier",
	"overseas_educated",
	"recruitment",
] as const;

/** end_date 为空表示至今；department_path 按 ORG_SEPARATOR 拼接；segment_key 用于合并相邻段，留空则不合并。 */
const ASSIGNMENT_COLUMNS = [
	"emp_id",
	"start_date",
	"end_date",
	"department",
	"department_path",
	"title",
	"level",
	"seq_l1",
	"seq_l2",
	"seq_l3",
	"segment_key",
] as const;

/** end_date 为空时以入职日截止；unemployed 为真时仅保留在时间线，不参与检索与解析。 */
const EXTERNAL_COLUMNS = [
	"emp_id",
	"start_date",
	"end_date",
	"company",
	"title",
	"description",
	"company_tag",
	"nature",
	"unemployed",
] as const;

/** rank 越大职级越高，同档（band）必须共享相同 rank。 */
const LEVEL_COLUMNS = ["level", "band", "rank"] as const;

const SEQUENCE_COLUMNS = ["seq_l1", "seq_l2"] as const;

/** kind 为 rating（档位在 scales）或 status（period_end 为空表示有效）；stream 不得为 level/education。 */
const STREAM_COLUMNS = ["stream", "kind", "label", "period", "notes"] as const;

const SCALE_COLUMNS = ["stream", "value", "rank"] as const;

/** 同人同流同期多条修订按 recorded_at 取最晚一条，无法判定唯一最晚时整组拒绝。 */
const RECORD_COLUMNS = [
	"emp_id",
	"stream",
	"period_start",
	"period_end",
	"value",
	"recorded_at",
] as const;

const INDUSTRY_COLUMNS = ["name", "parent"] as const;

/** 无上级集团时 group_name 填自身规范名；子公司行业不沿集团继承。 */
const COMPANY_COLUMNS = ["name", "group_name"] as const;

/** 只需填写最细一级行业，上级由管线自动展开。 */
const COMPANY_INDUSTRY_COLUMNS = ["company", "industry", "main"] as const;

const COMPANY_CIRCLE_COLUMNS = ["company", "circle"] as const;

/** raw_name 与 external.company 匹配时忽略大小写及首尾空白，规范名本身无需重复登记。 */
const COMPANY_ALIAS_COLUMNS = ["raw_name", "company"] as const;

export type SourceEmployee = Record<
	Exclude<(typeof EMPLOYEE_COLUMNS)[number], "overseas_educated">,
	string
> & {
	overseas_educated: boolean | null;
	major?: string;
	graduation_year?: string;
	linked_person_id?: string;
	phone?: string;
	email?: string;
};
export type SourceAssignment = Record<
	(typeof ASSIGNMENT_COLUMNS)[number],
	string
>;
export type SourceExternal = Record<
	Exclude<(typeof EXTERNAL_COLUMNS)[number], "unemployed">,
	string
> & { unemployed: boolean };

export type SourceLevel = Record<(typeof LEVEL_COLUMNS)[number], string>;
export type SourceStream = Record<(typeof STREAM_COLUMNS)[number], string>;
export type SourceScale = Record<(typeof SCALE_COLUMNS)[number], string>;
export type SourceRecord = Record<(typeof RECORD_COLUMNS)[number], string>;
export type SourceIndustry = Record<(typeof INDUSTRY_COLUMNS)[number], string>;
export type SourceCompany = Record<(typeof COMPANY_COLUMNS)[number], string>;
export type SourceCompanyIndustry = Record<
	Exclude<(typeof COMPANY_INDUSTRY_COLUMNS)[number], "main">,
	string
> & { main: boolean };
export type SourceCompanyCircle = Record<
	(typeof COMPANY_CIRCLE_COLUMNS)[number],
	string
>;
export type SourceCompanyAlias = Record<
	(typeof COMPANY_ALIAS_COLUMNS)[number],
	string
>;

export type SyncPart = "all" | "people" | "knowledge";

export type SourceData = {
	employees: SourceEmployee[];
	assignments: SourceAssignment[];
	external: SourceExternal[];
	levels: SourceLevel[];
	sequences: Record<(typeof SEQUENCE_COLUMNS)[number], string>[];
	streams: SourceStream[];
	scales: SourceScale[];
	records: SourceRecord[];
	industries: SourceIndustry[];
	companies: SourceCompany[];
	companyIndustries: SourceCompanyIndustry[];
	companyCircles: SourceCompanyCircle[];
	companyAliases: SourceCompanyAlias[];
};

export type RawRow = Record<string, unknown>;

function conform<C extends readonly string[]>(
	rows: RawRow[],
	columns: C,
	what: string,
) {
	return rows.map((row, index) => {
		const missing = columns.filter((column) => !Object.hasOwn(row, column));
		if (missing.length)
			throw new Error(
				`数据源的 ${what} 第 ${index + 1} 行缺少契约列：${missing.join("、")}`,
			);
		const out: Record<string, string> = {};
		for (const column of columns) out[column] = text(row[column]);
		return out as Record<C[number], string>;
	});
}

function text(value: unknown): string {
	if (value === null || value === undefined) return "";
	if (typeof value === "number")
		return Number.isFinite(value) ? String(value) : "";
	return String(value);
}

function flag(
	rows: RawRow[],
	what: string,
	column: string,
	index: number,
): boolean | null {
	const value = rows[index]?.[column];
	if (typeof value === "boolean") return value;
	if (value === null || value === undefined || value === "") return null;
	throw new Error(
		`数据源的 ${what} 第 ${index + 1} 行 ${column} 不是布尔值：${JSON.stringify(value)}`,
	);
}

export function sourceData(raw: {
	employees: RawRow[];
	assignments: RawRow[];
	external: RawRow[];
	levels: RawRow[];
	sequences: RawRow[];
	streams?: RawRow[];
	scales?: RawRow[];
	records?: RawRow[];
	industries?: RawRow[];
	companies?: RawRow[];
	companyIndustries?: RawRow[];
	companyCircles?: RawRow[];
	companyAliases?: RawRow[];
}): SourceData {
	const companyIndustries = raw.companyIndustries ?? [];
	return {
		employees: conform(raw.employees, EMPLOYEE_COLUMNS, "employees").map(
			(row, index) => ({
				...row,
				...Object.fromEntries(
					[
						"linked_person_id",
						"phone",
						"email",
						"major",
						"graduation_year",
					].flatMap((k) => {
						const v = text(raw.employees[index]?.[k]).trim();
						return v ? [[k, v]] : [];
					}),
				),
				overseas_educated: flag(
					raw.employees,
					"employees",
					"overseas_educated",
					index,
				),
			}),
		),
		assignments: conform(raw.assignments, ASSIGNMENT_COLUMNS, "assignments"),
		external: conform(raw.external, EXTERNAL_COLUMNS, "external").map(
			(row, index) => ({
				...row,
				unemployed:
					flag(raw.external, "external", "unemployed", index) ?? false,
			}),
		),
		levels: conform(raw.levels, LEVEL_COLUMNS, "levels"),
		sequences: conform(raw.sequences, SEQUENCE_COLUMNS, "sequences"),
		streams: conform(raw.streams ?? [], STREAM_COLUMNS, "streams"),
		scales: conform(raw.scales ?? [], SCALE_COLUMNS, "scales"),
		records: conform(raw.records ?? [], RECORD_COLUMNS, "records"),
		industries: conform(raw.industries ?? [], INDUSTRY_COLUMNS, "industries"),
		companies: conform(raw.companies ?? [], COMPANY_COLUMNS, "companies"),
		companyIndustries: conform(
			companyIndustries,
			COMPANY_INDUSTRY_COLUMNS,
			"company_industries",
		).map((row, index) => ({
			...row,
			main:
				flag(companyIndustries, "company_industries", "main", index) ?? false,
		})),
		companyCircles: conform(
			raw.companyCircles ?? [],
			COMPANY_CIRCLE_COLUMNS,
			"company_circles",
		),
		companyAliases: conform(
			raw.companyAliases ?? [],
			COMPANY_ALIAS_COLUMNS,
			"company_aliases",
		),
	};
}
