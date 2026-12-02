/**
 * 数据源与管线的唯一契约：员工档案、公司内任职、入职前经历、公司现行的岗位序列、职级分档，
 * 按期登记的记录（绩效评级、高潜池这类状态），以及入职前那些公司是什么（行业、集团、名企组合）。
 * 适配器提供摊平的事实，决定人群和源特有的切段、字段翻译；
 * 管线处理来源无关的区间校验、相邻段合并、时长及当前信息计算。
 */

/**
 * 学历的五档，从低到高。`employees.education_level` 只能写其中之一或留空：
 * 源里的写法（「硕士研究生」「技校」）由适配器归到这里，检索按档的先后比高低。
 * 这五档是通用的，不属于任何一家公司。
 */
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

/**
 * 一人一行。`emp_id` 是 HRIS 的员工标识，其余是详情页会读的档案字段。
 *
 * `school` 和 `school_tier` 说的都是最高学历那所学校；学校档的分法（985、QS100……）
 * 由数据源给，档与档之间没有高低，只按取值筛。`overseas_educated` 是最高学历是不是
 * 在海外取得：是、否，或者没有记录（留空）。
 */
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

/**
 * 公司内任职段，一段一行。`end_date` 留空表示至今。
 *
 * `department_path` 从最上一级（集团）写到这一段所在的部门，级与级之间是 `lib/org.ts` 的
 * `ORG_SEPARATOR`，如「示例科技>技术中心>平台技术部」：账号的数据范围按这一级一级的组织分配，
 * 源里的路径写法由适配器换成这种写法。
 *
 * `segment_key` 标识同一次任职，只被相邻段合并读。源系统里
 * 部门被重新登记、或一次异动被拆成两条时，会切出内容相同的相邻段——它们不是
 * 两段经历。判据由适配器给（组织 id + job code 比中文名可靠）；没有更好的东西时
 * 填 `department` + `title` 也是成立的。
 * 管线还要求部门、路径、岗位、职级、序列全部相同且时间连续；事实变化时保留分段。
 * 空值表示没有可靠判据；管线会报出数量并把这些记录各自保留为独立经历。
 */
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

/**
 * 入职前经历，一段一行。`end_date` 留空的以入职日为结束日。
 *
 * `company` 是源里登记的写法，不必是规范名：它对到哪家公司由 `company_aliases` 说。
 * `company_tag`、`nature` 是人事系统给这一段登记的公司档和企业性质。
 * `unemployed` 为真时岗位显示为「待业」且不接描述：待业段要保留（它解释了
 * 履历上的空档），但它不是一段可检索的经历。
 */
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

/**
 * 职级表，一个职级一行。`level` 是任职段上登记的职级原文，`band` 是它归入的档，
 * `rank` 是档的高低：越大越高，同一档的每一行写同一个数。
 *
 * 筛选和「某档及以上」都按档走，职级原文只在详情里显示。几条职级线（专业、管理）
 * 能不能比高低、怎么并档，由公司自己规定，所以这张表由适配器给。任职段上出现、
 * 表里没有的职级不进任何一档，管线会报出人数。
 */
const LEVEL_COLUMNS = ["level", "band", "rank"] as const;

/** 可供入职前经历对齐的公司现行序列，一对一级、二级序列一行。 */
const SEQUENCE_COLUMNS = ["seq_l1", "seq_l2"] as const;

/**
 * 记录流，一条流一行：`perf` 是一条绩效流，`hipo` 是一条高潜池。`kind` 说这条流的记录是什么：
 *
 * - `rating`：按期评级，每一期一档（半年一期的绩效）。档有高低，档位表在 `scales`。
 * - `status`：一段时间里处于某个状态（在高潜池里），`period_end` 留空表示仍有效。
 *
 * `label` 是中文名，`period` 是一期多长（「半年」），`notes` 是这条流的口径（怎么评、
 * 缺一期意味着什么），原样写进数据目录给查询理解读。流名 `level`、`education` 留给
 * 职级档与学历档，数据源不能用。
 */
const STREAM_COLUMNS = ["stream", "kind", "label", "period", "notes"] as const;

/** 评级流的档位表，一档一行：`rank` 越大越高，同一条流里档名唯一。 */
const SCALE_COLUMNS = ["stream", "value", "rank"] as const;

/**
 * 一条记录一行。评级是一期一档：`period_start`、`period_end` 是这一期的起止，`value`
 * 是档位表里的档。状态是一段：`period_end` 留空表示仍有效。
 *
 * 同一人同一流同一期（同一个 `period_start`）可以有几条修订，`recorded_at` 是登记时刻，
 * 管线只留最晚的一条；分不出最晚的那一组整组拒绝并报告。只有一条时可以留空。
 */
const RECORD_COLUMNS = [
	"emp_id",
	"stream",
	"period_start",
	"period_end",
	"value",
	"recorded_at",
] as const;

/**
 * 公司知识，五批行，回答「入职前那家公司是什么」。它不是人事系统知道的事，判断在数据源
 * 之外做完（查资料、综合判断），这里只接收结论；没有这部分知识的数据源五批都不给。
 *
 * 行业是一棵树，一个行业一行：`parent` 是上一级，顶层留空。细分的赛道就是行业的下级。
 */
const INDUSTRY_COLUMNS = ["name", "parent"] as const;

/**
 * 一家公司一行。`name` 是规范名，`group_name` 是它所属的集团（没有上级的写自己）。
 * 集团、子公司、业务品牌各是各的公司，各有各的行业，不沿上下级继承。
 */
const COMPANY_COLUMNS = ["name", "group_name"] as const;

/**
 * 公司做哪些行业，一家公司一个行业一行，写最细的那一级，上级由管线推出。
 * `main` 为真是主营（行业外的人对这家公司的第一反应），其余是涉足。
 */
const COMPANY_INDUSTRY_COLUMNS = ["company", "industry", "main"] as const;

/** 公司属于哪些约定俗成的名企组合（「四大」「MBB」），一家公司一个组合一行。 */
const COMPANY_CIRCLE_COLUMNS = ["company", "circle"] as const;

/**
 * 源里的公司写法对到哪家公司，一种写法一行。和 `external.company` 比时不分大小写、
 * 不计首尾空白；规范名自己不用再写一行。
 */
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

/** 一次抽取的全部产出。适配器的 `extract()` 返回它。 */
/** 员工快照与公共公司、序列目录可由同一适配器分别发布。 */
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

/** 适配器提供的原样行：键是列名，值还没有约定形态。 */
export type RawRow = Record<string, unknown>;

/**
 * 按契约列整理一张表；缺列时报出人看得懂的错误。额外列丢弃，字段修剪归管线处理。
 */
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

/** 任何标量 → 字符串。缺失变空串，绝不变成字面量 "null" 或 "NaN"。 */
function text(value: unknown): string {
	if (value === null || value === undefined) return "";
	if (typeof value === "number")
		return Number.isFinite(value) ? String(value) : "";
	return String(value);
}

/**
 * 契约内的标记是布尔，留空返回 `null`，缺失算什么由调用处说：待业、主营缺失即否，
 * 海外学历缺失是没有记录。具体源的标记格式由适配器转换。
 */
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

/**
 * 把适配器提供的几批行转成契约的形状。适配器的 `extract()` 最后调用它。
 * 记录的三批可以不给：没有记录流的数据源照样同步，目录里就没有评级和状态。
 * 公司知识的五批同样可以不给：入职前的经历照样同步，只是没有行业、集团和名企组合。
 */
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
