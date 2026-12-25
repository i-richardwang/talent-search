import { escapeRegExp } from "./text";

export type Contacts = { phone: string; email: string; wechat: string };

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_DIGITS = { min: 7, max: 15 } as const;
/** 微信号由 6–20 位字母、数字、下划线或减号组成；更短的登记值只在紧跟微信标签时才当作联系方式。 */
const WECHAT_ID_MIN = 6;
const WECHAT_LABELED_MIN = 3;

/** 只留数字；大陆手机号前的 0086 / 86 不计入，同一号码带不带国家码归为同一个值。 */
export function phoneDigits(raw: string): string {
	return raw
		.normalize("NFKC")
		.replace(/[^0-9]/g, "")
		.replace(/^(?:0086|86)(?=1\d{10}$)/, "");
}

export function contactPhone(raw: string): string | null {
	const digits = phoneDigits(raw);
	return digits.length >= PHONE_DIGITS.min && digits.length <= PHONE_DIGITS.max
		? digits
		: null;
}

export function contactEmail(raw: string): string | null {
	const email = raw.normalize("NFKC").trim().toLowerCase();
	return EMAIL_SHAPE.test(email) ? email : null;
}

const EMAIL = String.raw`[\w.%+-]+\s*@\s*[\w.-]+\s*\.\s*[a-z]{2,}`;
/**
 * 只认形态明确的电话：大陆手机号、带 + 国家码的号码、带区号的座机与带括号区号的北美格式。
 * 年份区间、日期与位数不符的指标数字都不在其中。
 */
const PHONE = [
	String.raw`(?:(?:\+|00)?86[ \t-]?)?1[3-9]\d(?:[ \t-]?\d{4}){2}`,
	String.raw`\+(?=(?:[ \t().-]*\d){8,15}(?!\d))\d{1,3}[ \t.-]?(?:\(\d{1,4}\)[ \t.-]?)?\d{2,4}(?:[ \t.-]?\d{2,4}){1,3}`,
	String.raw`(?:\(0\d{2,3}\)[ \t-]?|0\d{2,3}[ \t-])\d{7,8}`,
	String.raw`\(\d{3}\)[ \t]?\d{3}-\d{4}`,
].join("|");
const WECHAT_LABEL = String.raw`(?:微信号?|微讯|(?<![a-z0-9_])(?:we[ \t]*chat(?:[ \t]+id)?|wx(?:id)?|vx))`;
/** 字母开头的微信号或一串数字（手机号、QQ 号）；「微信：H5 开发」这类标题不在其中。 */
const HANDLE = String.raw`(?:[a-z][\w-]{${WECHAT_ID_MIN - 1},19}|\d{5,})`;
const DELIMITER = String.raw`[ \t]*[:：=][ \t]*`;
/** 标签后必须跟分隔符，且值的形态与标签相符；「微信 Google 登录接入」这类正文不是联系方式字段。 */
const LABELED = [
	`${WECHAT_LABEL}${DELIMITER}${HANDLE}`,
	String.raw`(?:手机号码?|手机|联系电话|电话|(?<![a-z0-9_])(?:tel|mobile|phone))${DELIMITER}[+(]?\d[\d \t()+.-]{5,}`,
	`(?:电子邮箱|邮箱|(?<![a-z0-9_])e-?mail)${DELIMITER}(?:${EMAIL})`,
	String.raw`联系方式${DELIMITER}[^\r\n,。;；]+`,
].join("|");
/** 明确写作「微信号 xxx」且形似账号的，不带分隔符也算；系统生成的 wxid_ 账号任何位置都算。 */
const WECHAT_ID = [
	String.raw`(?:微信号|(?<![a-z0-9_])we[ \t]*chat[ \t]+id)[ \t]*(?:为|是)?[ \t]*(?=[\w-]*[\d_])[a-z][\w-]{${WECHAT_ID_MIN - 1},19}(?![\w-])`,
	"(?<![a-z0-9_])wxid_[a-z0-9]{6,}(?![a-z0-9_])",
].join("|");

/** 夹在字母数字串里的数字段是哈希或编号的一部分，不是电话；紧贴 tel、phone 这类标签的除外。 */
const PHONE_START = String.raw`(?:(?<![a-z0-9])|(?<=(?<![a-z0-9])(?:tel|mobile|phone|cell|we[ \t]*chat|wx|vx)))`;
const PHONE_END = "(?![a-z0-9])";

const CONTACT_TEXT = new RegExp(
	`${LABELED}|${WECHAT_ID}|${EMAIL}|${PHONE_START}(?:${PHONE})${PHONE_END}`,
	"gi",
);

/** 登记的手机号：数字间允许空格、括号与连接符，大陆手机号允许带国家码。 */
function phonePattern(raw: string): string | null {
	const digits = contactPhone(raw);
	if (!digits) return null;
	const body = [...digits].join(String.raw`[ \t().-]{0,3}`);
	const prefix = /^1\d{10}$/.test(digits)
		? String.raw`(?:(?:\+|00)?86[ \t-]?)?`
		: String.raw`\+?\(?`;
	return `(?<!\\d)${prefix}${body}(?!\\d)`;
}

function wechatPattern(raw: string): string | null {
	const value = raw.normalize("NFKC").trim();
	if (value.length < WECHAT_LABELED_MIN) return null;
	const exact = `(?<![a-z0-9_])${escapeRegExp(value)}(?![a-z0-9_])`;
	return value.length >= WECHAT_ID_MIN
		? exact
		: `${WECHAT_LABEL}[ \\t]*(?:[:：=]|为|是)?[ \\t]*${exact}`;
}

function registeredPattern(contacts: Partial<Contacts>): RegExp | null {
	const email = contacts.email?.normalize("NFKC").trim();
	const parts = [
		email ? escapeRegExp(email) : null,
		contacts.phone ? phonePattern(contacts.phone) : null,
		contacts.wechat ? wechatPattern(contacts.wechat) : null,
	].filter((part) => part !== null);
	return parts.length > 0 ? new RegExp(parts.join("|"), "gi") : null;
}

function replaceContacts(
	text: string,
	contacts: Partial<Contacts> | undefined,
	replacement: string,
) {
	const registered = contacts && registeredPattern(contacts);
	const replaced = registered ? text.replace(registered, replacement) : text;
	return replaced.replace(CONTACT_TEXT, replacement);
}

/** 遮住联系方式；全角写法先按原文处理，仍有残留时再按规范化后的文本处理。 */
export function maskContactText(text: string, contacts?: Partial<Contacts>) {
	const masked = replaceContacts(text, contacts, "***");
	const normalized = masked.normalize("NFKC");
	const again = replaceContacts(normalized, contacts, "***");
	return again === normalized ? masked : again;
}

/** 入库前剥离联系方式：登记的手机、邮箱、微信按原值匹配，其余只认形态明确的联系方式。 */
export function cleanContactText(text: string, contacts?: Partial<Contacts>) {
	return replaceContacts(text.normalize("NFKC"), contacts, "").trim();
}

/** 调用方已做 NFKC 规范化，坐标与本地识别器一致。 */
export function contactRanges(text: string) {
	return Array.from(text.matchAll(CONTACT_TEXT), (match) => ({
		start: match.index,
		end: match.index + match[0].length,
	}));
}
