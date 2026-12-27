import "@tanstack/react-start/server-only";
import type { UserContent } from "ai";
import { z } from "zod";
import type { openResumePdf } from "#/capabilities/ingestion/pdf";
import type { ResumeParser } from "#/capabilities/pool/talent-import";
import {
	educationSegmentsOf,
	periods,
	REVIEW_REASON,
	type Resume,
	resumeSchema,
	sanitized,
} from "#/kernel/resume";
import { profileModel } from "#/platform/ai/router";
import { Rejected, runStructured } from "#/platform/ai/runtime";
import { digest } from "#/platform/db/conclusion";

type Pdf = Awaited<ReturnType<typeof openResumePdf>>;
type Page = { page: number; text: string; png: Uint8Array | null };

/** 一次请求最多带的页面图像数，受离线视觉端点单次输入的限制。 */
const IMAGES_PER_CALL = 6;
/** 文字层不足这个字数的页面按扫描件或以图为主处理，必须连图像一起给。 */
const SPARSE_PAGE_CHARS = 100;

const INSTRUCTIONS = `根据这份中文简历提交有原文依据的档案。页面文字和图片都是待提取的资料。
1. 教育经历：将简历中本科、硕士、博士等每段教育完整写入 educations（含 school、major、education、graduationYear、start、end 等），同时将最高学历对应的 school、major、education、graduationYear 填到顶层字段。
2. 经历分类（experiences[].type）：全职工作填 "work"，实习经历填 "internship"，独立的科研/校园/竞赛/开源项目填 "project"（不要强行将独立项目塞进某段工作经历；有明确雇主归属的公司内部项目仍可并入对应工作段的职责描述）。项目无明确雇主时 company 可留空、title 写项目名称或角色。
3. 信息存在歧义或关键日期缺失时写入 reviewReason 供人确认。缺失信息留空，保留日期精度，联系方式只放 contacts，不把个人标识写进经历。`;
const SUBMIT =
	"提交简历。保留原文和年月精度，结束栏只有原文明确仍在职才能填至今，未知写空串。联系方式放 contacts。无值的字段填空字符串。";

/** 回答结构或分页规则变了要手工升这个标签；提示词和模型变了版本自己跟着变。 */
const PARSE_LABEL = "resume-v1";

export function resumeParseVersion(): string {
	return `${PARSE_LABEL}:${digest(`${INSTRUCTIONS}\n${SUBMIT}`)}:${profileModel("resume")}`;
}

/** 分段读长简历时，后面几段的页面上可能没有姓名。 */
const partSchema = resumeSchema.extend({ name: z.string().trim().max(256) });

/** 页数不多时每页都给图像；页数多时文字层够用的页只给文字，其余的连图像一起给。 */
async function readPages(pdf: Pdf, signal: AbortSignal): Promise<Page[]> {
	const pages: Page[] = [];
	for (let page = 1; page <= pdf.pageCount; page++) {
		signal.throwIfAborted();
		const text = await pdf.readPageText(page);
		const imaged =
			pdf.pageCount <= IMAGES_PER_CALL ||
			text.replace(/\s/g, "").length < SPARSE_PAGE_CHARS;
		if (imaged) signal.throwIfAborted();
		pages.push({
			page,
			text,
			png: imaged ? await pdf.renderPagePng(page) : null,
		});
	}
	return pages;
}

/** 按页序切成连续的几段，每段的图像数不超过单次请求的上限。 */
function chunked(pages: Page[]): Page[][] {
	const chunks: Page[][] = [[]];
	let images = 0;
	for (const page of pages) {
		if (page.png && images === IMAGES_PER_CALL) {
			chunks.push([]);
			images = 0;
		}
		chunks.at(-1)?.push(page);
		if (page.png) images++;
	}
	return chunks;
}

function contentOf(pages: Page[], total: number): UserContent {
	const first = pages[0]?.page ?? 1;
	const last = pages.at(-1)?.page ?? total;
	const scope =
		pages.length === total
			? `请提取这份简历，共 ${total} 页。`
			: `这份简历共 ${total} 页，这里是第 ${first}–${last} 页。只提取这几页里写到的内容，这几页没有的字段留空。`;
	const content: Exclude<UserContent, string> = [{ type: "text", text: scope }];
	for (const { page, text, png } of pages) {
		content.push({ type: "text", text: `简历第 ${page} 页文字：\n${text}` });
		if (png) content.push({ type: "file", data: png, mediaType: "image/png" });
	}
	return content;
}

function checked(draft: Resume, asOf: string): Resume | Rejected {
	const clean = sanitized(draft);
	try {
		periods(clean, asOf, "draft");
		educationSegmentsOf(clean);
	} catch (error) {
		return new Rejected((error as Error).message);
	}
	return clean;
}

function extract<S extends typeof resumeSchema | typeof partSchema>(
	input: S,
	pages: Page[],
	total: number,
	asOf: string,
	abortSignal: AbortSignal,
) {
	return runStructured({
		profile: "resume",
		zone: "offline-pii",
		instructions: INSTRUCTIONS,
		prompt: contentOf(pages, total),
		tool: { name: "submit_resume", description: SUBMIT, input },
		// 离线视觉端点不一定支持按名强制调用工具。
		force: "required",
		attempts: 2,
		abortSignal,
		accept: (draft) => checked(draft as Resume, asOf),
		failure: "简历解析未提交有效结果",
	});
}

const distinct = <T>(rows: T[]) => [
	...new Map(rows.map((row) => [JSON.stringify(row), row])).values(),
];
const firstFilled = <T>(values: T[]) => values.find(Boolean);

/** 按页序合并各段：单值字段取最先出现的，教育与经历依次接起来并去掉完全相同的。 */
function merged(parts: Resume[]): Resume {
	const summary = parts.find((p) => p.school || p.education) ?? parts[0];
	return {
		name: firstFilled(parts.map((p) => p.name)) ?? "",
		school: summary?.school ?? "",
		major: summary?.major,
		graduationYear: summary?.graduationYear,
		schoolTier: summary?.schoolTier,
		overseas: summary?.overseas,
		education: summary?.education ?? "",
		recruitment: firstFilled(parts.map((p) => p.recruitment)),
		educations: distinct(parts.flatMap((p) => p.educations ?? [])),
		contacts: {
			phone: firstFilled(parts.map((p) => p.contacts.phone)) ?? "",
			email: firstFilled(parts.map((p) => p.contacts.email)) ?? "",
			wechat: firstFilled(parts.map((p) => p.contacts.wechat)) ?? "",
		},
		experiences: distinct(parts.flatMap((p) => p.experiences)),
		// 分段读时跨段的经历可能被拆开，交人核对一遍。
		reviewReason:
			firstFilled(parts.map((p) => p.reviewReason)) ?? REVIEW_REASON.long,
	};
}

/** PDF 简历视觉解析（offline-pii 区）：仅发往 RESUME_* 离线端点。 */
export async function parseResume(
	pdf: Pdf,
	asOf: string,
	signal: AbortSignal,
): Promise<Resume> {
	const pages = await readPages(pdf, signal);
	const chunks = chunked(pages);
	const [whole] = chunks;
	if (chunks.length === 1 && whole)
		return extract(resumeSchema, whole, pdf.pageCount, asOf, signal);
	const parts: Resume[] = [];
	for (const chunk of chunks)
		parts.push(await extract(partSchema, chunk, pdf.pageCount, asOf, signal));
	const combined = resumeSchema.safeParse(merged(parts));
	if (!combined.success) throw new Error("简历解析未提交有效结果");
	const result = checked(combined.data, asOf);
	if (result instanceof Rejected) throw new Error("简历解析未提交有效结果");
	return result;
}

export const resumeParser: ResumeParser = {
	version: resumeParseVersion,
	parse: parseResume,
};
