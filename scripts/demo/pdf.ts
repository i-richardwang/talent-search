import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
	access,
	mkdir,
	mkdtemp,
	readFile,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import type { Resume } from "#/capabilities/ingestion/resume";
import { demoProcessEnv } from "./env";

const exec = promisify(execFile);

function escapeHtml(text: string) {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");
}

function htmlOf(resume: Resume, label: string) {
	const contacts = Object.values(resume.contacts).filter(Boolean).join(" · ");
	const experiences = resume.experiences
		.map(
			(e) => `
		<section>
			<div class="period">${escapeHtml(e.start)} — ${escapeHtml(e.end || "待核对")}</div>
			<h3>${escapeHtml(e.title)}</h3>
			<div class="company">${escapeHtml(e.company)}</div>
			<p>${escapeHtml(e.description)}</p>
		</section>`,
		)
		.join("");
	return `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><title>合成演示简历</title>
<style>
	@page { size: A4; margin: 20mm; }
	body { margin: 0; font: 13px/1.65 "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif; color: #202532; }
	header { border-bottom: 2px solid #24577a; padding-bottom: 14px; }
	h1 { font-size: 32px; margin: 4px 0; }
	h2 { color: #24577a; font-size: 16px; margin-top: 24px; }
	h3 { margin: 0 0 2px; font-size: 15px; }
	p { margin: 7px 0 0; }
	section { break-inside: avoid; margin-bottom: 18px; }
	.period { float: right; color: #485668; }
	.company, .label, footer { color: #485668; }
	footer { margin-top: 30px; border-top: 1px solid #ccd4df; padding-top: 8px; }
</style>
<header>
	<div class="label">合成演示简历 · ${escapeHtml(label)}</div>
	<h1>${escapeHtml(resume.name)}</h1>
	<div>${escapeHtml([resume.school, resume.education].filter(Boolean).join(" · "))}</div>
	<div>${escapeHtml(contacts)}</div>
</header>
<h2>工作经历</h2>
${experiences}
<footer>本文件仅用于本地功能演示，全部内容均为虚构。</footer>
</html>`;
}

/** 仅含 ASCII，确保字符长度与 PDF 字节偏移一致。 */
function stubPdf(key: string) {
	const stream = `BT /F1 18 Tf 36 785 Td (Synthetic demo resume) Tj 0 -24 Td /F1 10 Tf (${key}) Tj ET\n`;
	const objects = [
		"<< /Type /Catalog /Pages 2 0 R >>",
		"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
		"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
		"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
		`<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
	];
	let pdf = "%PDF-1.4\n";
	const offsets = objects.map((object, index) => {
		const offset = pdf.length;
		pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
		return offset;
	});
	const xref = pdf.length;
	pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
	for (const offset of offsets)
		pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
	pdf += `trailer\n<< /Root 1 0 R /Size ${objects.length + 1} >>\nstartxref\n${xref}\n%%EOF\n`;
	return Buffer.from(pdf, "ascii");
}

async function executable(path: string) {
	try {
		await access(path, constants.X_OK);
		return (await stat(path)).isFile();
	} catch {
		return false;
	}
}

async function findBrowser() {
	const configured = process.env.CHROME_PATH;
	if (configured !== undefined) {
		if (!configured || !(await executable(configured)))
			throw new Error("CHROME_PATH 必须指向可执行的 Chrome、Edge 或 Chromium");
		return resolve(configured);
	}
	const mac = [
		"Google Chrome.app/Contents/MacOS/Google Chrome",
		"Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
		"Chromium.app/Contents/MacOS/Chromium",
	].map((app) => join("/Applications", app));
	const windows = [
		process.env.ProgramFiles,
		process.env["ProgramFiles(x86)"],
		process.env.LOCALAPPDATA,
	].flatMap((dir) =>
		dir
			? [
					join(dir, "Google", "Chrome", "Application", "chrome.exe"),
					join(dir, "Microsoft", "Edge", "Application", "msedge.exe"),
					join(dir, "Chromium", "Application", "chrome.exe"),
				]
			: [],
	);
	const names =
		process.platform === "win32"
			? ["chrome.exe", "msedge.exe", "chromium.exe"]
			: [
					"google-chrome",
					"google-chrome-stable",
					"microsoft-edge",
					"chromium",
					"chromium-browser",
				];
	const onPath = (process.env.PATH ?? "")
		.split(delimiter)
		.filter(Boolean)
		.flatMap((dir) => names.map((name) => join(dir, name)));
	const platform =
		process.platform === "darwin"
			? mac
			: process.platform === "win32"
				? windows
				: [];
	for (const path of [...platform, ...onPath])
		if (await executable(path)) return resolve(path);
	return null;
}

function isPdf(bytes: Buffer) {
	return bytes.subarray(0, 5).toString() === "%PDF-";
}

export function resumePdfs(mode: "chrome" | "stub", filesDir: string) {
	let browser: ReturnType<typeof findBrowser> | undefined;
	const cache = join(filesDir, ".pdf-cache");
	return async (resume: Resume, label: string) => {
		const html = htmlOf(resume, label);
		const key = createHash("sha256").update(html).digest("hex");
		if (mode === "stub") return stubPdf(key);
		const entry = join(cache, `${key}.pdf`);
		const hit = await readFile(entry).catch((error: NodeJS.ErrnoException) => {
			if (error.code !== "ENOENT") throw error;
			return null;
		});
		if (hit && isPdf(hit)) return hit;
		browser ??= findBrowser();
		const executable = await browser;
		if (!executable) return stubPdf(key);

		const work = await mkdtemp(join(tmpdir(), "talent-demo-chrome-"));
		try {
			const input = join(work, "resume.html");
			const output = join(work, "resume.pdf");
			await writeFile(input, html);
			await exec(
				executable,
				[
					"--headless",
					"--disable-gpu",
					"--disable-background-networking",
					"--no-first-run",
					"--no-pdf-header-footer",
					`--user-data-dir=${join(work, "profile")}`,
					`--print-to-pdf=${output}`,
					pathToFileURL(input).href,
				],
				{
					env: demoProcessEnv({}, process.env),
					timeout: 20_000,
					killSignal: "SIGKILL",
				},
			);
			const bytes = await readFile(output);
			if (!isPdf(bytes)) throw new Error("浏览器未生成有效的简历 PDF");
			await mkdir(cache, { recursive: true, mode: 0o700 });
			const staging = await mkdtemp(join(cache, ".render-"));
			try {
				const temp = join(staging, "resume.pdf");
				await writeFile(temp, bytes, { mode: 0o600 });
				await rename(temp, entry);
			} finally {
				await rm(staging, { recursive: true, force: true });
			}
			return bytes;
		} finally {
			await rm(work, { recursive: true, force: true, maxRetries: 3 });
		}
	};
}
