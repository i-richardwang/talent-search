import { durationMonths } from "#/kernel/dates";
import {
	EDUCATION_LADDER,
	educationRank,
	parseGraduationYear,
} from "#/kernel/education";
import type { CompanyMeta } from "#/kernel/experience";
import { orgPathOf } from "#/kernel/org";
import { ORDINAL_STREAM } from "#/kernel/search/ordinal";
import type {
	SourceAssignment,
	SourceCompany,
	SourceCompanyAlias,
	SourceCompanyCircle,
	SourceCompanyIndustry,
	SourceData,
	SourceEmployee,
	SourceExternal,
	SourceIndustry,
	SourceLevel,
	SourceRecord,
	SourceScale,
	SourceStream,
} from "./contract";
import type { Report } from "./report";

export type EmployeeRow = {
	emp_id: string;
	linked_person_id: string | null;
	name: string;
	cur_dept: string;
	cur_dept_path: string;
	cur_title: string;
	cur_seq_l1: string;
	cur_seq_l2: string;
	cur_seq_l3: string;
	cur_level: string;
	cur_level_band: string;
	cur_level_rank: number | null;
	hire_date: string | null;
	education_level: string;
	education_rank: number | null;
	school: string;
	major: string;
	graduation_year: number | null;
	school_tier: string;
	overseas_educated: boolean | null;
	recruitment: string;
};

export type ExperienceRow = {
	emp_id: string;
	kind: "internal" | "external";
	unemployed: boolean;
	start_date: string;
	end_date: string | null;
	company: string;
	department: string;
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

export type ScaleRow = { stream: string; value: string; rank: number };

export type RecordRow = {
	emp_id: string;
	stream: string;
	period_start: string;
	period_end: string | null;
	value: string;
};

export type IndustryRow = { name: string; parent: string | null };

export type CompanyRow = {
	name: string;
	group_name: string;
	industries: string[];
	main_industries: string[];
	circles: string[];
};

export type CompanyAliasRow = { raw_name: string; company: string };
/** 经历上的公司写法对到哪家声明的公司；对不上或有歧义时为 undefined。 */
export type CompanyResolver = (spelling: string) => string | undefined;

export const UNEMPLOYED = "待业";

const DAY_MS = 86_400_000;

type Maybe = Date | null | "invalid";

/** 区分空值（null，允许开放区间）与非法格式（"invalid"，须拒绝），避免错误结束日被误判为开放区间。 */
function parseDate(value: string): Maybe {
	const text = value.trim();
	if (!text) return null;
	const matched = /^(\d{4})[-/](\d{2})[-/](\d{2})(?:[ T].*)?$/.exec(text);
	if (!matched) return "invalid";
	const year = Number(matched[1]);
	const month = Number(matched[2]);
	const day = Number(matched[3]);
	const at = new Date(Date.UTC(year, month - 1, day));
	// Date.UTC 对不存在的日期（如 2 月 30 日）会自动进位，需反查年月日校验。
	if (
		at.getUTCFullYear() !== year ||
		at.getUTCMonth() !== month - 1 ||
		at.getUTCDate() !== day
	)
		return "invalid";
	return at;
}

/** 按本地日历日构造 UTC 午夜日期：人事生效日以本地日历登记，若取 UTC 日期会导致东八区早 8 点前误拒当日生效记录。 */
function today(): Date {
	const now = new Date();
	return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
}

function isoDate(at: Date): string {
	return at.toISOString().slice(0, 10);
}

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

function settled<T extends { start: Maybe; end: Maybe }>(rows: T[]) {
	return rows.map((row) => {
		if (!(row.start instanceof Date) || row.end === "invalid")
			throw new Error("日期校验漏掉了一段无效区间");
		return { ...row, start: row.start, end: row.end };
	});
}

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

function mergeAdjacent(
	rows: Omit<Segment, "months">[],
	asOf: Date,
	report: Report,
): Segment[] {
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

function required(end: Date | null): Date {
	if (end === null) throw new Error("结束日校验漏掉了一段没有结束日的经历");
	return end;
}

function companyMeta(row: {
	company_tag: string;
	nature: string;
}): CompanyMeta | null {
	const meta: CompanyMeta = {};
	if (row.company_tag) meta.company_tag = row.company_tag;
	if (row.nature) meta.nature = row.nature;
	return Object.keys(meta).length ? meta : null;
}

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

function few(ids: string[]): string {
	return ids.slice(0, 5).join("、") + (ids.length > 5 ? "…" : "");
}

function tallied(counts: Map<string, number>, unit: string): string {
	const sorted = [...counts].sort((a, b) => b[1] - a[1]);
	const total = sorted.reduce((n, [, c]) => n + c, 0);
	return `${total} ${unit}（${few(sorted.map(([value, n]) => `${value} ${n}`))}）`;
}

const RESERVED_STREAMS = new Set<string>(Object.values(ORDINAL_STREAM));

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

function nameKey(name: string): string {
	return name.trim().toLowerCase();
}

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
	resolveCompany: CompanyResolver;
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
	const spellings = new Set<string>(known.keys());
	for (const [index, row] of data.companyAliases.entries()) {
		const where = `数据源的 company_aliases 第 ${index + 1} 行`;
		const key = nameKey(row.raw_name);
		if (!key) throw new Error(`${where}没有写法`);
		declared(row.company, where);
		const targets = byAlias.get(key) ?? new Set();
		byAlias.set(key, targets.add(row.company.trim()));
		spellings.add(row.raw_name.trim());
	}
	const byName = new Map<string, Set<string>>();
	for (const name of known.keys()) {
		const key = nameKey(name);
		byName.set(key, (byName.get(key) ?? new Set()).add(name));
	}
	const only = (targets: Set<string> | undefined) =>
		targets?.size === 1 ? [...targets][0] : undefined;
	/** 先按别名、再按规范名对，不分大小写和首尾空白；别名对到不止一家时哪家都不算。 */
	const resolveCompany = (spelling: string) => {
		const key = nameKey(spelling);
		const aliased = byAlias.get(key);
		if (aliased) return only(aliased);
		return known.has(spelling.trim()) ? spelling.trim() : only(byName.get(key));
	};

	// 公司知识不依赖谁待过：声明的公司、别名与规范名本身都成立，外部人才库的经历才能对上。
	const aliases = new Map<string, string>();
	for (const spelling of spellings) {
		const company = resolveCompany(spelling);
		if (company) aliases.set(spelling, company);
	}
	const worked = outside.filter((row) => !row.unemployed && row.company);
	const unresolved = new Map<string, Set<string>>();
	let resolvedSegments = 0;
	for (const row of worked) {
		const company = resolveCompany(row.company);
		if (company) {
			aliases.set(row.company, company);
			resolvedSegments++;
		} else
			unresolved.set(
				row.company,
				(unresolved.get(row.company) ?? new Set()).add(row.emp_id),
			);
	}

	const companies = [...known].sort().map(([name, company]) => ({
		name,
		group_name: company.group,
		industries: withAncestors(company.industries, parentOf),
		main_industries: withAncestors(company.main, parentOf),
		circles: [...company.circles].sort(),
	}));

	if (known.size > 0) {
		report(`  公司 ${companies.length} 家，认得的写法 ${aliases.size} 种`);
		const ambiguous = [...byAlias.values()].filter((t) => t.size > 1).length;
		if (ambiguous)
			report(`  别名对到不止一家公司 ${ambiguous} 种写法，这些写法不算`);
		if (worked.length > 0) {
			const labelled = worked.filter((row) => {
				const company = aliases.get(row.company);
				return company && declared(company, "公司知识").industries.size > 0;
			}).length;
			report(
				`  入职前 ${worked.length} 段里 ${resolvedSegments} 段对上了公司，${labelled} 段有行业`,
			);
		}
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
		resolveCompany,
	};
}

const UNRESOLVED_LISTED = 30;

export function build(
	data: SourceData,
	report: Report,
	asOf: Date = today(),
	signal?: AbortSignal,
): {
	employee: EmployeeRow[];
	experience: ExperienceRow[];
	streams: StreamRow[];
	scale: ScaleRow[];
	records: RecordRow[];
	industries: IndustryRow[];
	companies: CompanyRow[];
	companyAliases: CompanyAliasRow[];
	resolveCompany: CompanyResolver;
} {
	signal?.throwIfAborted();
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
			profile.linked_person_id,
			profile.name,
			profile.hire_date?.getTime() ?? null,
			profile.education_level,
			profile.school,
			profile.major,
			profile.graduation_year,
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

	signal?.throwIfAborted();
	const internal = buildInternal(assignments, asOf, report);
	report(`  公司内 ${internal.length} 段`);

	const bands = levelBands(data.levels);
	const employee = buildEmployee(profiles, internal, bands, report);
	const hireDates = new Map<string, Date>();
	for (const profile of profiles)
		if (profile.hire_date) hireDates.set(profile.emp_id, profile.hire_date);

	signal?.throwIfAborted();
	const outside = buildExternal(external, hireDates, asOf, report);
	const idle = outside.filter((row) => row.unemployed).length;
	report(`  入职前 ${outside.length} 段（其中待业 ${idle} 段）`);
	signal?.throwIfAborted();
	const knowledge = buildCompanies(data, outside, report);

	const combined = [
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
	];
	// 上游导出可能含完全相同的经历行，先按内容去重避免触发唯一约束导致整次同步回滚。
	const uniqueExperience = new Map<string, ExperienceRow>();
	for (const row of combined) {
		const key = JSON.stringify([
			row.emp_id,
			row.kind,
			row.unemployed,
			row.start_date,
			row.end_date,
			row.company,
			row.department,
			row.department_path,
			row.company_meta,
			row.title,
			row.seq_l1,
			row.seq_l2,
			row.seq_l3,
			row.level,
			row.description,
		]);
		if (!uniqueExperience.has(key)) uniqueExperience.set(key, row);
	}
	if (combined.length !== uniqueExperience.size)
		report(
			`  经历整行重复 ${combined.length - uniqueExperience.size} 段，已去重`,
		);
	const experience = [...uniqueExperience.values()].sort(
		(a, b) =>
			a.emp_id.localeCompare(b.emp_id) ||
			a.start_date.localeCompare(b.start_date),
	);

	signal?.throwIfAborted();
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
		resolveCompany: knowledge.resolveCompany,
	};
}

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
