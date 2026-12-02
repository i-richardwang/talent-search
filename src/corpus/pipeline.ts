import { durationMonths } from "#/lib/dates";
/**
 * 源契约转换为 employee、experience、记录与公司知识各表写入行的纯管线。
 * 拒绝并报告非法、倒置、缺开始日或未来生效的区间；补齐开放区间，合并相邻同键段，
 * 计算时长、当前信息、职级档与学历档；记录按期去重修订。asOf 由调用方指定或使用当地日历日。
 */

import { type CompanyMeta, ORDINAL_STREAM } from "#/db/schema";
import { orgPathOf } from "#/lib/org";
import {
	EDUCATION_LADDER,
	educationRank,
	type SourceAssignment,
	type SourceCompany,
	type SourceCompanyAlias,
	type SourceCompanyCircle,
	type SourceCompanyIndustry,
	type SourceData,
	type SourceEmployee,
	type SourceExternal,
	type SourceIndustry,
	type SourceLevel,
	type SourceRecord,
	type SourceScale,
	type SourceStream,
} from "./contract";
import type { Report } from "./report";

export type EmployeeRow = {
	emp_id: string;
	linked_person_id: string | null;
	name: string;
	cur_dept: string;
	/** 当前所在部门的完整路径，账号的数据范围按它判断；没有当前公司内任职时为空 */
	cur_dept_path: string;
	cur_title: string;
	cur_seq_l1: string;
	cur_seq_l2: string;
	cur_seq_l3: string;
	cur_level: string;
	/** 当前职级归入的档；职级表里没有这个职级时为空 */
	cur_level_band: string;
	/** 档的高低，越大越高；没有档时为空 */
	cur_level_rank: number | null;
	/** ISO 日期；读不懂的留空 */
	hire_date: string | null;
	/** `EDUCATION_LADDER` 之一或空 */
	education_level: string;
	/** 学历在五档里的位置，从 1 起；没有学历时为空 */
	education_rank: number | null;
	school: string;
	major: string;
	graduation_year: number | null;
	/** 最高学历那所学校的档，数据源的写法 */
	school_tier: string;
	/** 最高学历是不是在海外取得；没有记录时为空 */
	overseas_educated: boolean | null;
	recruitment: string;
};

export type ExperienceRow = {
	emp_id: string;
	kind: "internal" | "external";
	unemployed: boolean;
	start_date: string;
	/** 为空表示至今 */
	end_date: string | null;
	/** 入职前经历的公司名；公司内任职为空 */
	company: string;
	/** 公司内任职的末级部门；入职前经历为空 */
	department: string;
	/** 公司内任职在段起始日有效的完整部门路径（`lib/org.ts` 的写法）；入职前经历为空 */
	department_path: string;
	company_meta: CompanyMeta | null;
	title: string;
	seq_l1: string;
	seq_l2: string;
	seq_l3: string;
	level: string;
	description: string;
	months: number;
};

export type StreamRow = {
	stream: string;
	kind: "rating" | "status";
	label: string;
	period: string;
	notes: string;
};

/** 一个档：职级档（`level`）、学历档（`education`）和各评级流的档都在这里。 */
export type ScaleRow = { stream: string; value: string; rank: number };

export type RecordRow = {
	emp_id: string;
	stream: string;
	period_start: string;
	/** 评级必有；状态为空表示仍有效 */
	period_end: string | null;
	value: string;
};

export type IndustryRow = { name: string; parent: string | null };

export type CompanyRow = {
	name: string;
	group_name: string;
	/** 做的全部行业，连同每一个的上级 */
	industries: string[];
	/** 其中的主营，连同上级 */
	main_industries: string[];
	circles: string[];
};

/** `raw_name` 是经历上登记的公司写法原样。 */
export type CompanyAliasRow = { raw_name: string; company: string };

/** 待业段的岗位显示。它不是一个岗位名，是「这段时间没有工作」的表达。 */
export const UNEMPLOYED = "待业";

const DAY_MS = 86_400_000;
/** 一个月按多少天算：公历年平均 365.25 天 ÷ 12。 */

/** 源里的一个日期还没读出来时的三种状态。 */
type Maybe = Date | null | "invalid";

/**
 * 源里的一个日期 → UTC 零点的时刻。
 *
 * 三种结果分得开，缺一不可：`null` 是**没有值**（契约允许的未知或开放区间），
 * `"invalid"` 是**有值但读不懂**，其余是那一天。两者都解析为空的话，一个错误的
 * 结束日会被当成开放区间，一段错误的历史会被当成当前经历。
 *
 * 只认 `YYYY-MM-DD` 和 `YYYY/MM/DD`，后面可以跟时刻（数仓导出常带 00:00:00），
 * 月和日必须是真实存在的那一天（`2024-13-01` 读不懂）。源里的别的写法归适配器翻译。
 */
function parseDate(value: string): Maybe {
	const text = value.trim();
	if (!text) return null;
	const matched = /^(\d{4})[-/](\d{2})[-/](\d{2})(?:[ T].*)?$/.exec(text);
	if (!matched) return "invalid";
	const year = Number(matched[1]);
	const month = Number(matched[2]);
	const day = Number(matched[3]);
	const at = new Date(Date.UTC(year, month - 1, day));
	// 2 月 30 日这种日子在 Date.UTC 里会滚到下个月，滚过就说明它压根不存在
	if (
		at.getUTCFullYear() !== year ||
		at.getUTCMonth() !== month - 1 ||
		at.getUTCDate() !== day
	)
		return "invalid";
	return at;
}

/**
 * 这台机器墙上的今天，表示成管线里日期通用的样子：UTC 午夜、只有年月日。
 *
 * 取**本地**日历日，不取 UTC 日历日：源里的日期是人事系统按当地日历登记的，
 * 跑同步的人看的也是墙上那本日历。取 UTC 的话，东八区每天早上八点前「今天」
 * 还是昨天，当天生效的任职段会被判成「生效日在未来」拒掉。
 */
function today(): Date {
	const now = new Date();
	return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
}

function isoDate(at: Date): string {
	return at.toISOString().slice(0, 10);
}

/**
 * 剔除并报告数量。**拒绝必须报告**——静默丢数据的管线没人能验收。
 *
 * 经历按段数，员工档案按行数：报告里的量词得和被拒的东西对得上。
 */
function reject<T>(
	rows: T[],
	bad: (row: T) => boolean,
	why: string,
	report: Report,
	unit = "段",
): T[] {
	const kept = rows.filter((row) => !bad(row));
	const dropped = rows.length - kept.length;
	if (dropped) report(`  ${why} ${dropped} ${unit}，已拒绝导入`);
	return kept;
}

/**
 * 校验跑完之后，把「可能读不懂」的两个日期收成确定的值。
 *
 * 抛出来的那条路走不到：上面每一条拒绝都已经跑过。它让类型系统承认这件事，校验漏了
 * 一种情况时当场报错。
 */
function settled<T extends { start: Maybe; end: Maybe }>(rows: T[]) {
	return rows.map((row) => {
		if (!(row.start instanceof Date) || row.end === "invalid")
			throw new Error("日期校验漏掉了一段无效区间");
		return { ...row, start: row.start, end: row.end };
	});
}

// ------------------------------------------------------------------ 公司内经历

/** 切段过程中的一段：日期已经读成时刻，文本已经修剪。 */
type Segment = {
	emp_id: string;
	start: Date;
	end: Date | null;
	department: string;
	department_path: string;
	title: string;
	level: string;
	seq_l1: string;
	seq_l2: string;
	seq_l3: string;
	segment_key: string;
	months: number;
};

function buildInternal(
	rows: SourceAssignment[],
	asOf: Date,
	report: Report,
): Segment[] {
	let parsed = rows.map((row) => ({
		emp_id: row.emp_id,
		start: parseDate(row.start_date),
		end: parseDate(row.end_date),
		department: row.department.trim(),
		department_path: orgPathOf(row.department_path),
		title: row.title.trim(),
		level: row.level.trim(),
		seq_l1: row.seq_l1.trim(),
		seq_l2: row.seq_l2.trim(),
		seq_l3: row.seq_l3.trim(),
		segment_key: row.segment_key.trim(),
	}));

	parsed = reject(
		parsed,
		(r) => r.start === "invalid" || r.end === "invalid",
		"公司内经历日期格式无效",
		report,
	);
	parsed = reject(
		parsed,
		(r) => r.start === null,
		"公司内经历缺少开始日期",
		report,
	);

	let dated = settled(parsed);
	dated = reject(
		dated,
		(r) => r.start > asOf,
		"公司内经历生效日在未来",
		report,
	);
	dated = reject(
		dated,
		(r) => r.end !== null && r.end > asOf,
		"公司内经历结束日在未来",
		report,
	);
	dated = reject(
		dated,
		(r) => r.end !== null && r.end < r.start,
		"公司内经历日期倒置",
		report,
	);

	const keyless = dated.filter((r) => !r.segment_key).length;
	if (keyless)
		report(`  公司内经历缺少 segment_key ${keyless} 段，已保留为独立经历`);

	return mergeAdjacent(dated, asOf, report);
}

/**
 * 合并任职标识与全部登记事实相同的相邻段，并按区间重算时长。
 *
 * 部门、路径、岗位、职级和序列均相同，且时间连续或重叠才合并。合并区间取
 * 最早开始和最晚结束，只要其中一段开放，合并结果就开放；重算时长截止到 `asOf`。
 */
function mergeAdjacent(
	rows: Omit<Segment, "months">[],
	asOf: Date,
	report: Report,
): Segment[] {
	/* 没有 key 的行各自成组：内容相同只是巧合，合并它们等于凭空拼出一段经历。 */
	const groups = new Map<string, Omit<Segment, "months">[]>();
	for (const [index, row] of rows.entries()) {
		const key = JSON.stringify([
			row.emp_id,
			row.segment_key ? `segment:${row.segment_key}` : `row:${index}`,
			row.department,
			row.department_path,
			row.title,
			row.level,
			row.seq_l1,
			row.seq_l2,
			row.seq_l3,
		]);
		const group = groups.get(key);
		if (group) group.push(row);
		else groups.set(key, [row]);
	}

	const merged: Omit<Segment, "months">[] = [];
	for (const group of groups.values()) {
		// 开放段排在最后：它的结束「至今」比任何一个具体日子都晚
		const sorted = [...group].sort(
			(a, b) =>
				a.start.getTime() - b.start.getTime() ||
				(a.end?.getTime() ?? Number.POSITIVE_INFINITY) -
					(b.end?.getTime() ?? Number.POSITIVE_INFINITY),
		);
		let current: Omit<Segment, "months"> | null = null;
		for (const row of sorted) {
			if (!current) {
				current = { ...row };
				continue;
			}
			const currentEnd = current.end ?? asOf;
			if (row.start.getTime() > currentEnd.getTime() + DAY_MS) {
				merged.push(current);
				current = { ...row };
				continue;
			}
			current.end =
				current.end === null || row.end === null
					? null
					: new Date(Math.max(current.end.getTime(), row.end.getTime()));
		}
		if (current) merged.push(current);
	}

	if (rows.length !== merged.length)
		report(`  合并内容相同的相邻段 ${rows.length - merged.length} 条`);

	return merged
		.map((row) => ({
			...row,
			months: durationMonths(row.start, row.end ?? asOf),
		}))
		.sort(
			(a, b) =>
				a.emp_id.localeCompare(b.emp_id) ||
				a.start.getTime() - b.start.getTime(),
		);
}

// ------------------------------------------------------------------ 入职前经历

function buildExternal(
	rows: SourceExternal[],
	hireDates: Map<string, Date>,
	asOf: Date,
	report: Report,
): ExperienceRow[] {
	let parsed = rows.map((row) => ({
		emp_id: row.emp_id,
		start: parseDate(row.start_date),
		end: parseDate(row.end_date),
		company: row.company.trim(),
		title: row.title.trim(),
		description: row.description.trim(),
		company_tag: row.company_tag.trim(),
		nature: row.nature.trim(),
		unemployed: row.unemployed,
	}));

	parsed = reject(
		parsed,
		(r) => r.start === "invalid" || r.end === "invalid",
		"入职前经历日期格式无效",
		report,
	);
	parsed = reject(
		parsed,
		(r) => r.start === null,
		"入职前经历缺少开始日期",
		report,
	);

	/*
	 * 用入职日作为开放区间的结束日；没有入职日的不导入。「一直干到入职这家公司为止」是这段
	 * 经历唯一说得通的读法；连入职日都没有时区间就没有边界，猜一个出来等于凭空
	 * 造经历。
	 */
	const closed = settled(parsed).map((row) => ({
		...row,
		end: row.end ?? hireDates.get(row.emp_id) ?? null,
	}));
	let valid = reject(
		closed,
		(r) => r.end === null,
		"入职前经历缺少结束日且无入职日",
		report,
	).map((row) => ({ ...row, end: required(row.end) }));

	valid = reject(valid, (r) => r.end < r.start, "入职前经历日期倒置", report);
	valid = reject(
		valid,
		(r) => r.start > asOf,
		"入职前经历生效日在未来",
		report,
	);
	valid = reject(valid, (r) => r.end > asOf, "入职前经历结束日在未来", report);
	// 入职前经历不能越过已知入职日；开放区间截止到入职日是合法的边界。
	valid = reject(
		valid,
		(r) => {
			const hire = hireDates.get(r.emp_id);
			return hire !== undefined && r.end > hire;
		},
		"入职前经历结束日晚于入职日",
		report,
	);

	return valid.map((row) => ({
		emp_id: row.emp_id,
		kind: "external" as const,
		unemployed: row.unemployed,
		start_date: isoDate(row.start),
		end_date: isoDate(row.end),
		company: row.company,
		department: "",
		department_path: "",
		company_meta: companyMeta(row),
		title: row.unemployed ? UNEMPLOYED : row.title,
		seq_l1: "",
		seq_l2: "",
		seq_l3: "",
		level: "",
		description: row.unemployed ? "" : row.description,
		months: durationMonths(row.start, row.end),
	}));
}

/** 补结束日那一条拒绝跑过之后，结束日一定在。理由同 `settled`。 */
function required(end: Date | null): Date {
	if (end === null) throw new Error("结束日校验漏掉了一段没有结束日的经历");
	return end;
}

/** 公司属性只存非空项。整体为空时写 NULL，不写 `{}`。 */
function companyMeta(row: {
	company_tag: string;
	nature: string;
}): CompanyMeta | null {
	const meta: CompanyMeta = {};
	if (row.company_tag) meta.company_tag = row.company_tag;
	if (row.nature) meta.nature = row.nature;
	return Object.keys(meta).length ? meta : null;
}

// -------------------------------------------------------------------- 员工表

/** 已归一化的档案行：日期读过，文本修剪过。 */
type Profile = {
	emp_id: string;
	linked_person_id: string | null;
	name: string;
	hire_date: Date | null;
	education_level: string;
	school: string;
	major: string;
	graduation_year: number | null;
	school_tier: string;
	overseas_educated: boolean | null;
	recruitment: string;
};

function parseGraduationYear(
	value: string | undefined,
): number | null | "invalid" {
	const raw = value?.trim() ?? "";
	if (!raw) return null;
	if (!/^\d{4}$/.test(raw)) return "invalid";
	const year = Number(raw);
	return year >= 1950 && year <= 2100 ? year : "invalid";
}

/**
 * 入职日读不懂时留空并报出来——它不像经历上那两个日期那样定义一段区间，缺了
 * 只是详情页少一行、入职前开放段少一个结束日，为此拒绝整个人反而丢得更多。
 */
function normalizeProfiles(rows: SourceEmployee[], report: Report): Profile[] {
	let invalid = 0;
	let invalidGradYear = 0;
	const offLadder = new Map<string, number>();
	const out = rows.map((row) => {
		const hire = parseDate(row.hire_date);
		if (hire === "invalid") invalid++;
		const gradYear = parseGraduationYear(row.graduation_year);
		if (gradYear === "invalid") invalidGradYear++;
		const education = row.education_level.trim();
		const known = !education || educationRank(education) !== null;
		if (!known) offLadder.set(education, (offLadder.get(education) ?? 0) + 1);
		return {
			emp_id: row.emp_id.trim(),
			linked_person_id: row.linked_person_id?.trim() || null,
			name: row.name.trim(),
			hire_date: hire === "invalid" ? null : hire,
			education_level: known ? education : "",
			school: row.school.trim(),
			major: row.major?.trim() ?? "",
			graduation_year: gradYear === "invalid" ? null : gradYear,
			school_tier: row.school_tier.trim(),
			overseas_educated: row.overseas_educated,
			recruitment: row.recruitment.trim(),
		};
	});
	if (invalid) report(`  员工档案入职日期格式无效 ${invalid} 行，入职日已留空`);
	if (invalidGradYear)
		report(`  员工档案毕业年份格式无效 ${invalidGradYear} 行，毕业年份已留空`);
	if (offLadder.size)
		report(`  学历不在五档之内 ${tallied(offLadder, "行")}，学历已留空`);
	return out;
}

type Band = { band: string; rank: number };

/** 适配器的职级分档规则：档名非空、档高为整数，职级归档与档名高度各自唯一。无效规则拒绝整轮同步。 */
function levelBands(rows: SourceLevel[]): Map<string, Band> {
	const bands = new Map<string, Band>();
	const heights = new Map<string, number>();
	for (const [index, row] of rows.entries()) {
		const level = row.level.trim();
		const band = row.band.trim();
		const rank = Number.parseInt(row.rank.trim(), 10);
		const where = `数据源的 levels 第 ${index + 1} 行`;
		if (!level || !band || String(rank) !== row.rank.trim())
			throw new Error(`${where}不完整：${JSON.stringify(row)}`);
		const before = bands.get(level);
		if (before && (before.band !== band || before.rank !== rank))
			throw new Error(`${where}：职级 ${level} 归了两个档`);
		const height = heights.get(band);
		if (height !== undefined && height !== rank)
			throw new Error(`${where}：档 ${band} 有两个高度 ${height} 与 ${rank}`);
		bands.set(level, { band, rank });
		heights.set(band, rank);
	}
	return bands;
}

/**
 * 档案字段来自归一化后的源行，`cur_*` 从唯一的开放公司内经历算出来。
 *
 * 当前部门、岗位、序列、职级不从源的快照里另取一份：那样库里就有两个「他现在
 * 在哪」，而时间线和结果行会各读一个。没有开放段就没有当前岗位；同时存在多段
 * 开放经历时，单值当前字段无法表达事实，因此留空并报出数据冲突，不猜一段。
 */
function buildEmployee(
	profiles: Profile[],
	internal: Segment[],
	bands: Map<string, Band>,
	report: Report,
): EmployeeRow[] {
	const open = new Map<string, Segment>();
	const ambiguous = new Set<string>();
	for (const segment of internal) {
		if (segment.end !== null) continue;
		if (open.has(segment.emp_id)) ambiguous.add(segment.emp_id);
		open.set(segment.emp_id, segment);
	}
	if (ambiguous.size) {
		const ids = [...ambiguous].sort();
		report(
			`  当前公司内经历冲突 ${ids.length} 人（${few(ids)}），当前字段已留空`,
		);
		for (const empId of ambiguous) open.delete(empId);
	}

	const unbanded = new Map<string, number>();
	const rows = [...profiles]
		.sort((a, b) => a.emp_id.localeCompare(b.emp_id))
		.map((profile) => {
			const current = open.get(profile.emp_id);
			const level = current?.level ?? "";
			const band = bands.get(level);
			if (level && !band) unbanded.set(level, (unbanded.get(level) ?? 0) + 1);
			return {
				emp_id: profile.emp_id,
				linked_person_id: profile.linked_person_id,
				name: profile.name,
				cur_dept: current?.department ?? "",
				cur_dept_path: current?.department_path ?? "",
				cur_title: current?.title ?? "",
				cur_seq_l1: current?.seq_l1 ?? "",
				cur_seq_l2: current?.seq_l2 ?? "",
				cur_seq_l3: current?.seq_l3 ?? "",
				cur_level: level,
				cur_level_band: band?.band ?? "",
				cur_level_rank: band?.rank ?? null,
				hire_date: profile.hire_date ? isoDate(profile.hire_date) : null,
				education_level: profile.education_level,
				education_rank: educationRank(profile.education_level),
				school: profile.school,
				major: profile.major,
				graduation_year: profile.graduation_year,
				school_tier: profile.school_tier,
				overseas_educated: profile.overseas_educated,
				recruitment: profile.recruitment,
			};
		});
	if (unbanded.size)
		report(`  当前职级不在职级表里 ${tallied(unbanded, "人")}，不进任何一档`);
	const placeless = rows.filter((row) => !row.cur_dept_path).length;
	if (placeless)
		report(`  没有当前部门路径 ${placeless} 人，不在任何账号的数据范围里`);
	return rows;
}

/** 报告里点几个名字就够了：读的人要的是「是哪一类人」，不是一份名单。 */
function few(ids: string[]): string {
	return ids.slice(0, 5).join("、") + (ids.length > 5 ? "…" : "");
}

function tallied(counts: Map<string, number>, unit: string): string {
	const sorted = [...counts].sort((a, b) => b[1] - a[1]);
	const total = sorted.reduce((n, [, c]) => n + c, 0);
	return `${total} ${unit}（${few(sorted.map(([value, n]) => `${value} ${n}`))}）`;
}

// ---------------------------------------------------------------------- 记录

/** 职级档与学历档在 `scale` 里的流名，数据源的记录流不能用。 */
const RESERVED_STREAMS = new Set<string>(Object.values(ORDINAL_STREAM));

/** 记录流的声明：流名非空、唯一、不占用保留名，种类是两种之一。无效声明拒绝整轮同步。 */
function recordStreams(rows: SourceStream[]): StreamRow[] {
	const out = new Map<string, StreamRow>();
	for (const [index, row] of rows.entries()) {
		const where = `数据源的 streams 第 ${index + 1} 行`;
		const stream = row.stream.trim();
		const kind = row.kind.trim();
		if (!stream || !row.label.trim())
			throw new Error(`${where}不完整：${JSON.stringify(row)}`);
		if (RESERVED_STREAMS.has(stream))
			throw new Error(`${where}：流名 ${stream} 留给职级档与学历档`);
		if (kind !== "rating" && kind !== "status")
			throw new Error(`${where}：kind 只能是 rating 或 status`);
		if (out.has(stream)) throw new Error(`${where}：流 ${stream} 重复声明`);
		out.set(stream, {
			stream,
			kind,
			label: row.label.trim(),
			period: row.period.trim(),
			notes: row.notes.trim(),
		});
	}
	return [...out.values()];
}

/**
 * 档位表：职级档来自 `levels`，学历五档来自契约，评级流的档来自 `scales`。
 * 评级流的档名在流里唯一、档高为整数；档位表只属于评级流。无效档位表拒绝整轮同步。
 */
function scaleRows(
	bands: Map<string, Band>,
	streams: StreamRow[],
	rows: SourceScale[],
): ScaleRow[] {
	const out: ScaleRow[] = [];
	const seen = new Set<string>();
	for (const { band, rank } of bands.values()) {
		const key = `${ORDINAL_STREAM.level}\u0001${band}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ stream: ORDINAL_STREAM.level, value: band, rank });
	}
	for (const [index, value] of EDUCATION_LADDER.entries())
		out.push({ stream: ORDINAL_STREAM.education, value, rank: index + 1 });
	const ratings = new Set(
		streams.filter((s) => s.kind === "rating").map((s) => s.stream),
	);
	for (const [index, row] of rows.entries()) {
		const where = `数据源的 scales 第 ${index + 1} 行`;
		const stream = row.stream.trim();
		const value = row.value.trim();
		const rank = Number.parseInt(row.rank.trim(), 10);
		if (!stream || !value || String(rank) !== row.rank.trim())
			throw new Error(`${where}不完整：${JSON.stringify(row)}`);
		if (!ratings.has(stream))
			throw new Error(`${where}：${stream} 不是 streams 里声明的评级流`);
		const key = `${stream}\u0001${value}`;
		if (seen.has(key))
			throw new Error(`${where}：${stream} 的档 ${value} 重复`);
		seen.add(key);
		out.push({ stream, value, rank });
	}
	return out;
}

/**
 * 记录：拒绝并报告不属于声明过的流、日期读不懂、缺开始日、倒置、开始日在未来的行；
 * 评级还必须有结束日、档在档位表里。同一人同一流同一期的几条修订按 `recorded_at`
 * 留最晚的一条；最晚的不止一条且档不同、或修订缺登记时刻时，分不出哪条是最终的，
 * 整组拒绝。
 */
function buildRecords(
	rows: SourceRecord[],
	streams: StreamRow[],
	scale: ScaleRow[],
	asOf: Date,
	report: Report,
): RecordRow[] {
	const kindOf = new Map(streams.map((s) => [s.stream, s.kind]));
	const bands = new Set(scale.map((s) => `${s.stream}\u0001${s.value}`));
	type Parsed = {
		emp_id: string;
		stream: string;
		start: Maybe;
		end: Maybe;
		value: string;
		recorded: Maybe;
	};
	let parsed: Parsed[] = rows.map((row) => ({
		emp_id: row.emp_id.trim(),
		stream: row.stream.trim(),
		start: parseDate(row.period_start),
		end: parseDate(row.period_end),
		value: row.value.trim(),
		recorded: parseDate(row.recorded_at),
	}));
	const unit = "条";
	parsed = reject(
		parsed,
		(r) => !kindOf.has(r.stream),
		"记录不属于声明过的流",
		report,
		unit,
	);
	parsed = reject(
		parsed,
		(r) =>
			r.start === "invalid" || r.end === "invalid" || r.recorded === "invalid",
		"记录日期格式无效",
		report,
		unit,
	);
	parsed = reject(
		parsed,
		(r) => r.start === null,
		"记录缺少开始日",
		report,
		unit,
	);
	parsed = reject(
		parsed,
		(r) => r.start instanceof Date && r.end instanceof Date && r.end < r.start,
		"记录日期倒置",
		report,
		unit,
	);
	parsed = reject(
		parsed,
		(r) => r.start instanceof Date && r.start > asOf,
		"记录开始日在未来",
		report,
		unit,
	);
	parsed = reject(
		parsed,
		(r) => kindOf.get(r.stream) === "rating" && r.end === null,
		"评级缺少这一期的结束日",
		report,
		unit,
	);
	parsed = reject(
		parsed,
		(r) =>
			kindOf.get(r.stream) === "rating" &&
			!bands.has(`${r.stream}\u0001${r.value}`),
		"评级的档不在档位表里",
		report,
		unit,
	);
	parsed = reject(parsed, (r) => !r.value, "记录缺少取值", report, unit);

	const groups = new Map<string, Parsed[]>();
	for (const r of parsed) {
		const key = `${r.emp_id}\u0001${r.stream}\u0001${isoDate(r.start as Date)}`;
		const group = groups.get(key);
		if (group) group.push(r);
		else groups.set(key, [r]);
	}
	const out: RecordRow[] = [];
	let revised = 0;
	let ambiguous = 0;
	for (const group of groups.values()) {
		const distinct = new Map(
			group.map((r) => [
				JSON.stringify([
					r.value,
					r.end instanceof Date ? isoDate(r.end) : null,
					r.recorded instanceof Date ? isoDate(r.recorded) : null,
				]),
				r,
			]),
		);
		let final = [...distinct.values()];
		if (final.length > 1) {
			revised++;
			if (final.some((r) => !(r.recorded instanceof Date))) final = [];
			else {
				const latest = Math.max(
					...final.map((r) => (r.recorded as Date).getTime()),
				);
				final = final.filter((r) => (r.recorded as Date).getTime() === latest);
			}
			if (final.length !== 1) {
				ambiguous++;
				continue;
			}
		}
		const [r] = final as [Parsed];
		out.push({
			emp_id: r.emp_id,
			stream: r.stream,
			period_start: isoDate(r.start as Date),
			period_end: r.end instanceof Date ? isoDate(r.end) : null,
			value: r.value,
		});
	}
	if (revised)
		report(
			`  同一期有多条修订 ${revised} 组，按登记时刻留最终一条` +
				(ambiguous ? `；其中 ${ambiguous} 组分不出最终一条，已拒绝导入` : ""),
		);
	return out.sort(
		(a, b) =>
			a.emp_id.localeCompare(b.emp_id) ||
			a.stream.localeCompare(b.stream) ||
			a.period_start.localeCompare(b.period_start),
	);
}

// ------------------------------------------------------------------ 公司知识

/** 公司写法怎么比：不分大小写，不计首尾空白。 */
function nameKey(name: string): string {
	return name.trim().toLowerCase();
}

/** 行业树：名字非空、唯一，上级声明过，没有环。无效的树拒绝整轮同步。 */
function industryTree(rows: SourceIndustry[]): Map<string, string | null> {
	const parentOf = new Map<string, string | null>();
	for (const [index, row] of rows.entries()) {
		const name = row.name.trim();
		const where = `数据源的 industries 第 ${index + 1} 行`;
		if (!name) throw new Error(`${where}没有行业名`);
		if (parentOf.has(name)) throw new Error(`${where}：行业 ${name} 重复声明`);
		parentOf.set(name, row.parent.trim() || null);
	}
	for (const [name, parent] of parentOf) {
		if (parent !== null && !parentOf.has(parent))
			throw new Error(`行业 ${name} 的上级 ${parent} 没有声明`);
		const seen = new Set([name]);
		for (let up = parent; up !== null; up = parentOf.get(up) ?? null) {
			if (seen.has(up)) throw new Error(`行业 ${name} 的上级成环`);
			seen.add(up);
		}
	}
	return parentOf;
}

/** 几个行业连同各自的每一级上级，按名字排。 */
function withAncestors(
	names: Iterable<string>,
	parentOf: Map<string, string | null>,
): string[] {
	const out = new Set<string>();
	for (const name of names)
		for (
			let at: string | null = name;
			at !== null && !out.has(at);
			at = parentOf.get(at) ?? null
		)
			out.add(at);
	return [...out].sort();
}

/**
 * 公司知识 → 行业树、人才库里出现过的公司、经历上的写法对到哪家公司。
 *
 * 管线不判断公司是什么，只核对数据源给的结论自洽（引用的公司和行业都声明过），把行业
 * 展开到上级，再把入职前经历上的公司写法对上去：先按别名，再按规范名。一种写法按别名
 * 对到两家公司时哪家都不算。没人待过的公司不留。对不上的写法按人数报出来，
 * 由维护公司知识的一方去补。
 */
function buildCompanies(
	data: {
		industries: SourceIndustry[];
		companies: SourceCompany[];
		companyIndustries: SourceCompanyIndustry[];
		companyCircles: SourceCompanyCircle[];
		companyAliases: SourceCompanyAlias[];
	},
	outside: ExperienceRow[],
	report: Report,
): {
	industries: IndustryRow[];
	companies: CompanyRow[];
	aliases: CompanyAliasRow[];
} {
	const parentOf = industryTree(data.industries);

	const known = new Map<
		string,
		{
			group: string;
			industries: Set<string>;
			main: Set<string>;
			circles: Set<string>;
		}
	>();
	for (const [index, row] of data.companies.entries()) {
		const name = row.name.trim();
		const where = `数据源的 companies 第 ${index + 1} 行`;
		if (!name) throw new Error(`${where}没有公司名`);
		if (known.has(name)) throw new Error(`${where}：公司 ${name} 重复`);
		known.set(name, {
			group: row.group_name.trim() || name,
			industries: new Set(),
			main: new Set(),
			circles: new Set(),
		});
	}
	const declared = (company: string, where: string) => {
		const found = known.get(company.trim());
		if (!found) throw new Error(`${where}：公司 ${company} 不在 companies 里`);
		return found;
	};
	for (const [index, row] of data.companyIndustries.entries()) {
		const where = `数据源的 company_industries 第 ${index + 1} 行`;
		const company = declared(row.company, where);
		const name = row.industry.trim();
		if (!parentOf.has(name))
			throw new Error(`${where}：行业 ${name} 不在 industries 里`);
		company.industries.add(name);
		if (row.main) company.main.add(name);
	}
	for (const [index, row] of data.companyCircles.entries()) {
		const where = `数据源的 company_circles 第 ${index + 1} 行`;
		const circle = row.circle.trim();
		if (!circle) throw new Error(`${where}没有组合名`);
		declared(row.company, where).circles.add(circle);
	}

	const byAlias = new Map<string, Set<string>>();
	for (const [index, row] of data.companyAliases.entries()) {
		const where = `数据源的 company_aliases 第 ${index + 1} 行`;
		const key = nameKey(row.raw_name);
		if (!key) throw new Error(`${where}没有写法`);
		declared(row.company, where);
		const targets = byAlias.get(key) ?? new Set();
		byAlias.set(key, targets.add(row.company.trim()));
	}
	const byName = new Map<string, Set<string>>();
	for (const name of known.keys()) {
		const key = nameKey(name);
		byName.set(key, (byName.get(key) ?? new Set()).add(name));
	}
	const only = (targets: Set<string> | undefined) =>
		targets?.size === 1 ? [...targets][0] : undefined;

	const worked = outside.filter((row) => !row.unemployed && row.company);
	const aliases = new Map<string, string>();
	const unresolved = new Map<string, Set<string>>();
	let resolvedSegments = 0;
	for (const row of worked) {
		const key = nameKey(row.company);
		const aliased = byAlias.get(key);
		const company = aliased ? only(aliased) : only(byName.get(key));
		if (company) {
			aliases.set(row.company, company);
			resolvedSegments++;
		} else
			unresolved.set(
				row.company,
				(unresolved.get(row.company) ?? new Set()).add(row.emp_id),
			);
	}

	const companies = [...new Set(aliases.values())].sort().map((name) => {
		const company = declared(name, "公司知识");
		return {
			name,
			group_name: company.group,
			industries: withAncestors(company.industries, parentOf),
			main_industries: withAncestors(company.main, parentOf),
			circles: [...company.circles].sort(),
		};
	});

	if (known.size > 0) {
		const labelled = worked.filter((row) => {
			const company = aliases.get(row.company);
			return company && declared(company, "公司知识").industries.size > 0;
		}).length;
		report(
			`  公司 ${companies.length} 家：入职前 ${worked.length} 段里 ${resolvedSegments} 段对上了公司，${labelled} 段有行业`,
		);
		const ambiguous = [...byAlias.values()].filter((t) => t.size > 1).length;
		if (ambiguous)
			report(`  别名对到不止一家公司 ${ambiguous} 种写法，这些写法不算`);
		if (unresolved.size) {
			const byPeople = [...unresolved]
				.map(([name, people]) => [name, people.size] as const)
				.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
			report(
				`  公司写法没对上 ${unresolved.size} 种，人多的：${byPeople
					.slice(0, UNRESOLVED_LISTED)
					.map(([name, people]) => `${name} ${people} 人`)
					.join("、")}`,
			);
		}
	}

	return {
		industries: [...parentOf].map(([name, parent]) => ({ name, parent })),
		companies,
		aliases: [...aliases]
			.map(([raw_name, company]) => ({ raw_name, company }))
			.sort((a, b) => a.raw_name.localeCompare(b.raw_name)),
	};
}

/** 同步报告里列出多少种没对上的公司写法：够维护的人排出先补哪些。 */
const UNRESOLVED_LISTED = 30;

// ---------------------------------------------------------------------- 入口

/**
 * `asOf` 是这一次同步眼里的「今天」：公司内的开放段算时长截止到它，生效日晚于它
 * 的记录是脏数据。默认取当天，调用方给一个固定值就能让整条管线可复现。
 */
export function build(
	data: SourceData,
	report: Report,
	asOf: Date = today(),
): {
	employee: EmployeeRow[];
	experience: ExperienceRow[];
	streams: StreamRow[];
	scale: ScaleRow[];
	records: RecordRow[];
	industries: IndustryRow[];
	companies: CompanyRow[];
	companyAliases: CompanyAliasRow[];
} {
	let profiles = normalizeProfiles(data.employees, report);
	profiles = reject(
		profiles,
		(p) => !p.emp_id,
		"员工档案缺少工号",
		report,
		"行",
	);

	// 完全重复是导出毛刺；同工号冲突无法确定权威值，整个人退出本次人群。
	const unique = new Map<string, Profile>();
	for (const profile of profiles) {
		const identity = JSON.stringify([
			profile.emp_id,
			profile.name,
			profile.hire_date?.getTime() ?? null,
			profile.education_level,
			profile.school,
			profile.school_tier,
			profile.overseas_educated,
			profile.recruitment,
		]);
		if (!unique.has(identity)) unique.set(identity, profile);
	}
	if (profiles.length !== unique.size)
		report(`  员工档案整行重复 ${profiles.length - unique.size} 行，已去重`);
	profiles = [...unique.values()];

	const seen = new Map<string, number>();
	for (const profile of profiles)
		seen.set(profile.emp_id, (seen.get(profile.emp_id) ?? 0) + 1);
	const conflicting = [...seen]
		.filter(([, count]) => count > 1)
		.map(([empId]) => empId)
		.sort();
	if (conflicting.length) {
		report(
			`  员工档案字段冲突 ${conflicting.length} 人（${few(conflicting)}），已连同其经历拒绝导入`,
		);
		const rejected = new Set(conflicting);
		profiles = profiles.filter((profile) => !rejected.has(profile.emp_id));
	}

	const population = new Set(profiles.map((profile) => profile.emp_id));
	report(`  人群 ${population.size} 人`);

	const assignments = inPopulation(
		data.assignments,
		population,
		"公司内经历",
		report,
	);
	const external = inPopulation(
		data.external,
		population,
		"入职前经历",
		report,
	);

	const internal = buildInternal(assignments, asOf, report);
	report(`  公司内 ${internal.length} 段`);

	const bands = levelBands(data.levels);
	const employee = buildEmployee(profiles, internal, bands, report);
	const hireDates = new Map<string, Date>();
	for (const profile of profiles)
		if (profile.hire_date) hireDates.set(profile.emp_id, profile.hire_date);

	const outside = buildExternal(external, hireDates, asOf, report);
	const idle = outside.filter((row) => row.unemployed).length;
	report(`  入职前 ${outside.length} 段（其中待业 ${idle} 段）`);
	const knowledge = buildCompanies(data, outside, report);

	const experience = [
		...internal.map(
			(segment): ExperienceRow => ({
				emp_id: segment.emp_id,
				kind: "internal",
				unemployed: false,
				start_date: isoDate(segment.start),
				end_date: segment.end ? isoDate(segment.end) : null,
				company: "",
				department: segment.department,
				department_path: segment.department_path,
				company_meta: null,
				title: segment.title,
				seq_l1: segment.seq_l1,
				seq_l2: segment.seq_l2,
				seq_l3: segment.seq_l3,
				level: segment.level,
				description: "",
				months: segment.months,
			}),
		),
		...outside,
	].sort(
		(a, b) =>
			a.emp_id.localeCompare(b.emp_id) ||
			a.start_date.localeCompare(b.start_date),
	);

	const streams = recordStreams(data.streams);
	const scale = scaleRows(bands, streams, data.scales);
	const records = buildRecords(
		inPopulation(data.records, population, "记录", report),
		streams,
		scale,
		asOf,
		report,
	);
	if (streams.length)
		report(`  记录 ${records.length} 条（${streams.length} 条流）`);

	return {
		employee,
		experience,
		streams,
		scale,
		records,
		industries: knowledge.industries,
		companies: knowledge.companies,
		companyAliases: knowledge.aliases,
	};
}

/**
 * 人群以 `employees` 为准：经历表里指向库外的人丢弃。
 *
 * 留着它们只会违反 `experience.emp_id` 的外键，报一条读不懂的数据库错误。
 */
function inPopulation<T extends { emp_id: string }>(
	rows: T[],
	population: Set<string>,
	what: string,
	report: Report,
): T[] {
	const cleaned = rows.map((row) => ({ ...row, emp_id: row.emp_id.trim() }));
	const kept = cleaned.filter((row) => population.has(row.emp_id));
	if (cleaned.length !== kept.length)
		report(
			`  ${what} 有 ${cleaned.length - kept.length} 段不属于本次人群，已忽略`,
		);
	return kept;
}
