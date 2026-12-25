import { contactRanges } from "./contact";

export type PiiRange = { start: number; end: number };
type Mention = PiiRange & { person: boolean };

// 识别时统一了字符形式，点击出处时仍须定位到用户原文的同一处。
export function originalRange(text: string) {
	if (text.normalize("NFKC") === text) return (range: PiiRange) => range;
	const boundaries = new Map<number, number>([[0, 0]]);
	let normalized = 0;
	for (const { segment, index } of new Intl.Segmenter().segment(text)) {
		normalized += segment.normalize("NFKC").length;
		boundaries.set(normalized, index + segment.length);
	}
	return (range: PiiRange) => {
		const start = boundaries.get(range.start),
			end = boundaries.get(range.end);
		return start === undefined || end === undefined
			? undefined
			: { start, end };
	};
}

const words = new Intl.Segmenter("zh-CN", { granularity: "word" });
const TITLE_END = "总监?|老师|同学|先生|女士|经理|工|姐|哥";
const FAMILY =
	"赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜戚谢邹喻柏水窦章云苏潘葛范彭郎鲁韦马苗方俞任袁柳唐罗薛伍余米贝姚孟顾尹江钟徐邱骆高夏蔡田胡霍虞万柯管卢莫房丁邓洪包左石崔龚程邢闫杜叶贾刘黄林郭梁宋萧董肖熊段雷龙史邵傅戴汪赖廖曾白毛郝";
const TITLE = new RegExp(
	`(\\p{Script=Han})(?:${TITLE_END})|[老小]([${FAMILY}])`,
	"gu",
);
// 用户主动查找时可以试查复姓或简称，只增加候选，不作为身份判断。
const LOOKUP = new RegExp(
	`^(?:(\\p{Script=Han}{1,2})(?:${TITLE_END})|[老小](\\p{Script=Han}))$`,
	"u",
);
const IDENTIFIER =
	/(?:员工编号|人员编号|工号|证件号|身份证号?)\s*[:=为是]?\s*[a-z0-9_-]+|(?<!\d)\d{17}[\dX](?!\d)/gi;

export function containsIdentifier(text: string) {
	return text.search(IDENTIFIER) >= 0;
}

export function employeeNumber(raw: string) {
	return /^(?:员工编号|工号)\s*[:=为是]?\s*([a-z0-9_-]+)$/i.exec(
		raw.normalize("NFKC").trim(),
	)?.[1];
}

export function shortSurname(name: string) {
	const matched = LOOKUP.exec(name);
	return matched?.[1] ?? matched?.[2];
}

/** 有重叠时只保留并集。含联系方式的片段绝不当作可查找的人名。 */
export function replacePii(
	text: string,
	detected: readonly (PiiRange & { kind: string })[],
	known: RegExp | undefined,
	replace: (value: string, person: boolean, range: PiiRange) => string,
) {
	const ranges: Mention[] = contactRanges(text).map((r) => ({
		...r,
		person: false,
	}));
	// 只在完整词边界补称谓，避免从「基金经理」或「小程序」中间截走几个字。
	let segments: Intl.Segments | undefined;
	for (const pattern of [IDENTIFIER, TITLE, known]) {
		if (!pattern) continue;
		for (const m of text.matchAll(pattern)) {
			const end = m.index + m[0].length;
			if (pattern === TITLE) {
				// 并列称谓之间的连词也算词界，避免「张总和王总」被切成「张 / 总和 / 王 / 总」。
				segments ??= words.segment(text.replace(/[和与]/g, " "));
				if (
					segments.containing(m.index)?.index !== m.index ||
					(m[1] &&
						segments.containing(m.index + m[1].length)?.index !==
							m.index + m[1].length) ||
					(end < text.length && segments.containing(end)?.index !== end)
				)
					continue;
			}
			ranges.push({
				start: m.index,
				end,
				person: pattern !== IDENTIFIER,
			});
		}
	}
	for (const { start, end, kind } of detected) {
		if (
			!Number.isInteger(start) ||
			!Number.isInteger(end) ||
			start < 0 ||
			end <= start ||
			end > text.length
		)
			throw new Error("本地识别结果无效");
		// 联系日期、工作起止与回访时间是整理任务的必要事实。
		if (
			kind === "date" &&
			!/(?:出生|生日|生于|生辰|DOB)/i.test(text.slice(start, end)) &&
			!/(?:出生|生日|生于|生辰|DOB)\D{0,6}$/i.test(
				text.slice(Math.max(0, start - 12), start),
			)
		)
			continue;
		ranges.push({ start, end, person: kind === "person" });
	}
	const merged: Mention[] = [];
	for (const r of ranges.sort((a, b) => a.start - b.start || b.end - a.end)) {
		const last = merged.at(-1);
		if (!last || last.end <= r.start) merged.push(r);
		else {
			last.end = Math.max(last.end, r.end);
			last.person &&= r.person;
		}
	}
	let cursor = 0;
	let out = "";
	for (const r of merged) {
		out +=
			text.slice(cursor, r.start) +
			replace(text.slice(r.start, r.end), r.person, {
				start: r.start,
				end: r.end,
			});
		cursor = r.end;
	}
	return out + text.slice(cursor);
}
