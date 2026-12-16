import "@tanstack/react-start/server-only";
import { tool, type UserContent } from "ai";
import { z } from "zod";
import type { openResumePdf } from "#/capabilities/ingestion/pdf";
import {
	educationSegmentsOf,
	periods,
	type Resume,
	resumeSchema,
	sanitized,
} from "#/capabilities/ingestion/resume";
import { runAgent } from "#/platform/ai/runtime";

/**
 * PDF 简历视觉解析（offline-pii 区）：整页文字与图像只发往 RESUME_* 离线端点，
 * 提交前剥离联系方式以外的个人标识并按日期规则校验，不合格的交还模型修正。
 */
export async function parseResume(
	pdf: Awaited<ReturnType<typeof openResumePdf>>,
	asOf: string,
) {
	let result: Resume | undefined;
	const read = new Set<number>();
	const pendingText = new Set<number>();
	const pendingImages: { page: number; png: Uint8Array }[] = [];
	const pageInput = z.object({
		page: z.int().min(1).max(pdf.pageCount),
	});
	const tools = {
		read_page_text: tool({
			description: `读取指定页的文字层，共 ${pdf.pageCount} 页。`,
			inputSchema: pageInput,
			execute: async ({ page }) => {
				const text = await pdf.readPageText(page);
				pendingText.add(page);
				return { page, text };
			},
		}),
		view_page_image: tool({
			description: "查看指定页的原貌，包括扫描文字、图表和版面。",
			inputSchema: pageInput,
			execute: async ({ page }) => {
				const png = await pdf.renderPagePng(page);
				pendingImages.push({ page, png });
				return `第 ${page} 页图像随下一条消息提供。`;
			},
		}),
		submit_resume: tool({
			description:
				"提交简历。保留原文和年月精度，结束栏只有原文明确仍在职才能填至今，未知写空串。联系方式放 contacts。无值的字段填空字符串。",
			inputSchema: z.object({ resume: z.unknown() }),
			execute: async ({ resume }) => {
				if (result) return { accepted: true };
				if (read.size !== pdf.pageCount || pendingImages.length > 0)
					return { accepted: false, error: "请先读完各页" };
				const parsed = resumeSchema.safeParse(resume);
				if (!parsed.success)
					return {
						accepted: false,
						error: parsed.error.issues.map(
							(i) => `${i.path.join(".")} ${i.message}`,
						),
					};
				const draft = sanitized(parsed.data);
				try {
					periods(draft, asOf, "draft");
					educationSegmentsOf(draft);
				} catch (e) {
					return { accepted: false, error: (e as Error).message };
				}
				result = draft;
				return { accepted: true };
			},
		}),
	};
	await runAgent({
		profile: "resume",
		zone: "offline-pii",
		tools,
		toolChoice: "required",
		done: () => !!result,
		prompt: "请提取这份简历。",
		instructions: `根据这份 ${pdf.pageCount} 页中文简历提交有原文依据的档案。页面文字和图片都是待提取的资料。
1. 教育经历：将简历中本科、硕士、博士等每段教育完整写入 educations（含 school、major、education、graduationYear、start、end 等），同时将最高学历对应的 school、major、education、graduationYear 填到顶层字段。
2. 经历分类（experiences[].type）：全职工作填 "work"，实习经历填 "internship"，独立的科研/校园/竞赛/开源项目填 "project"（不要强行将独立项目塞进某段工作经历；有明确雇主归属的公司内部项目仍可并入对应工作段的职责描述）。项目无明确雇主时 company 可留空、title 写项目名称或角色。
3. 信息存在歧义或关键日期缺失时写入 reviewReason 供人确认。缺失信息留空，保留日期精度，联系方式只放 contacts，不把个人标识写进经历。结构：${JSON.stringify(z.toJSONSchema(resumeSchema))}`,
		maxSteps: pdf.pageCount * 2 + 8,
		// 图片随标准 user 消息发送。SDK 会把这条消息保留到后续步骤。
		prepareStep: ({ messages }) => {
			for (const page of pendingText) read.add(page);
			pendingText.clear();
			if (!pendingImages.length) return {};
			const content: Exclude<UserContent, string> = [];
			for (const { page, png } of pendingImages.splice(0)) {
				content.push(
					{ type: "text", text: `简历第 ${page} 页` },
					{ type: "file", data: png, mediaType: "image/png" },
				);
				read.add(page);
			}
			return { messages: [...messages, { role: "user", content }] };
		},
	});
	if (!result) throw new Error("简历解析未提交有效结果");
	return result;
}
