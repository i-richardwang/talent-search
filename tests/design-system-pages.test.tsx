/**
 * 设计系统的每一页在预览页里都渲染得出来；带页头的页，页头就是目录里写的标题
 * （组件页后面跟导出名），导出名是源文件里真实的导出。图标页的产品图标词表和页面
 * 代码对得上。只跑服务端渲染，不跑浏览器里的副作用。
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ResumeSources } from "#/components/resume-sources";
import { PersonProfile } from "#/routes/p/$personId";
import { Person } from "#/routes/s/$turnId/-components/person";
import { PAGES } from "../scripts/design-system/preview/pages";
import { PRODUCT_ICONS } from "../scripts/design-system/preview/pages/foundations/icons";
import {
	SAMPLE_EXTERNAL_PERSON,
	SAMPLE_PERSON_LISTS,
	SAMPLE_SOURCES,
} from "../scripts/design-system/preview/pages/product/talent-pool";
import { Routed } from "../scripts/design-system/preview/routed";
import { PreviewStateContext } from "../scripts/design-system/preview/state";
import {
	catalog,
	isPreviewPage,
} from "../scripts/design-system/shared/catalog";
import { previewState } from "./design-system-state";

const text = (html: string) => html.replace(/<[^>]*>/g, "");

describe("预览页", () => {
	for (const page of catalog.flatMap((module) =>
		module.pages.filter(isPreviewPage),
	)) {
		const header = page.module.content === "document";
		test(
			header ? `${page.title}：页头是目录里的标题` : `${page.title}：画得出来`,
			() => {
				const Page = PAGES[page.id];
				const html = renderToStaticMarkup(
					<PreviewStateContext value={previewState(page.id)}>
						<Page />
					</PreviewStateContext>,
				);
				if (!header) {
					assert.ok(html.length > 0);
					return;
				}
				const heading = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? "";
				assert.equal(text(heading), `${page.title}${page.name ?? ""}`);
			},
		);
	}
});

const tabLabels = (html: string) =>
	[...html.matchAll(/<button[^>]*role="tab"[^>]*>([^<]+)<\/button>/g)].map(
		(match) => match[1],
	);

const buttons = (html: string, variant: string) =>
	[...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)]
		.filter(([button]) =>
			button
				.match(/class="[^"]*"/)?.[0]
				.includes(`ui-button-variant-${variant}`),
		)
		.map(([, content]) => text(content ?? ""));

test("详情预览先显示履历，原件、联系记录和清单各有页签", () => {
	const page = "layouts/detail";
	const Page = PAGES[page];
	const html = renderToStaticMarkup(
		<PreviewStateContext value={previewState(page)}>
			<Page />
		</PreviewStateContext>,
	);
	assert.deepEqual(tabLabels(html), [
		"履历",
		"联系记录 · 2",
		"简历原件 · 1",
		"寻访清单 · 1",
	]);
	assert.match(text(html), /任职经历/);
	assert.doesNotMatch(text(html), /首次加微信建立联系/);
});

test("档案按人员类型和可见资料显示独立页签", () => {
	for (const [talentType, sources, expected] of [
		["在职员工", [], ["履历", "寻访清单"]],
		["在职员工", SAMPLE_SOURCES, ["履历", "简历原件 · 1", "寻访清单"]],
		["外部候选人", [], ["履历", "联系记录 · 0", "简历原件", "寻访清单"]],
	] as const) {
		const html = renderToStaticMarkup(
			<Routed url="/s/sample/p/sample">
				<Person
					person={{ ...SAMPLE_EXTERNAL_PERSON, talentType }}
					evidence={[]}
					timeline={[]}
					sources={[...sources]}
				/>
			</Routed>,
		);
		assert.deepEqual(tabLabels(html), [...expected]);
	}
});

test("档案名片用填充标签，登记和加入清单由顶栏提供", () => {
	const html = renderToStaticMarkup(
		<Routed url="/s/sample/p/sample">
			<Person
				currentTurnIds={["sample", "sample-platform-turn"]}
				evidence={[]}
				lists={SAMPLE_PERSON_LISTS}
				person={SAMPLE_EXTERNAL_PERSON}
				sources={SAMPLE_SOURCES}
				timeline={[]}
			/>
		</Routed>,
	);
	const header = html.match(/<header[^>]*>[\s\S]*?<\/header>/)?.[0] ?? "";
	const summary =
		html.split('aria-label="人员摘要"')[1]?.split("</section>")[0] ?? "";
	assert.equal((header.match(/ui-button-variant-primary/g) ?? []).length, 1);
	assert.deepEqual(buttons(header, "primary"), ["登记联系"]);
	assert.deepEqual(buttons(header, "fill"), ["加入清单"]);
	assert.match(header, /href="\/p\/ext-sample-01"/);
	assert.doesNotMatch(header, /href="\/p\/ext-sample-01"[^>]*target="_blank"/);
	assert.match(
		summary,
		/ui-tag-variant-filled ui-tag-color-success[^>]*>开放可聊<\/span>/,
	);
	assert.match(
		summary,
		/ui-tag-variant-filled[^>]*><a[^>]*href="\/pools\?poolId=external[^"]*"[^>]*>外部人才池<\/a><\/span>/,
	);
	assert.match(summary, /ui-tag-variant-filled[^>]*>技术中心储备池<\/span>/);
	assert.doesNotMatch(summary, /ui-tag-variant-outlined|登记联系/);
	assert.match(summary, /href="\/api\/resumes\/src-sample-2"/);
	assert.match(summary, /ui-button-outdent-end/);
	assert.match(summary, /适配的寻访清单 · 1/);
	assert.match(summary, /符合条件/);
	assert.doesNotMatch(summary, /平台技术负责人|去搜索确认/);
});

test("只读候选人与在职员工的顶栏主动作是加入清单", () => {
	for (const talentType of ["在职员工", "外部候选人"] as const) {
		const html = renderToStaticMarkup(
			<Routed url="/s/sample/p/sample" root={{ user: null }}>
				<Person
					person={{ ...SAMPLE_EXTERNAL_PERSON, talentType }}
					evidence={[]}
					timeline={[]}
					sources={SAMPLE_SOURCES}
				/>
			</Routed>,
		);
		const header = html.match(/<header[^>]*>[\s\S]*?<\/header>/)?.[0] ?? "";
		assert.deepEqual(buttons(header, "primary"), ["加入清单"]);
		assert.doesNotMatch(html, /登记联系|加入其他人才池/);
	}
});

test("独立档案左侧展示头像与主履历区，右侧常驻清单和联系记录且不重复主按钮", () => {
	const html = renderToStaticMarkup(
		<Routed url="/p/ext-sample-01">
			<PersonProfile
				interviews={[]}
				educations={[]}
				lists={SAMPLE_PERSON_LISTS}
				owner={{
					id: null,
					name: "",
					assignedAt: null,
					activeProtection: false,
					canClaim: true,
					canTransfer: false,
					canRelease: false,
				}}
				person={SAMPLE_EXTERNAL_PERSON}
				segments={[
					{
						id: 901,
						kind: "external",
						experienceType: "work",
						startDate: "2023-04-01",
						endDate: null,
						months: 44,
						company: "示例云科技",
						department: "",
						departmentPath: "",
						title: "资深推荐算法工程师",
						level: "",
						description: "负责精排模型优化。",
						seqL1: "",
						seqL2: "",
						seqL3: "",
						seqInferredL1: "技术",
						seqInferredL2: "算法",
						derived: true,
						unanswered: false,
						skills: [{ text: "推荐系统", engagement: "主导" }],
					},
				]}
				sources={SAMPLE_SOURCES}
				touches={[
					{
						id: 1,
						author: "招聘专员",
						created: "2026-04-01",
						canEdit: false,
						touch: {
							touched: "2026-04-01",
							intent: "推进中",
							nextFollowUp: "2026-04-10",
							notes: "约好技术初面。",
						},
					},
				]}
			/>
		</Routed>,
	);
	const [reading, sidebar] = html.split("<aside ");
	assert.deepEqual(tabLabels(reading ?? ""), ["履历", "简历原件 · 1"]);
	assert.match(reading ?? "", /履历与原件对照/);
	assert.match(
		reading ?? "",
		new RegExp(`<h1[^>]*>${SAMPLE_EXTERNAL_PERSON.name}</h1>`),
	);
	assert.match(reading ?? "", /ui-avatar/);
	assert.match(reading ?? "", /id="exp-901"/);
	assert.match(reading ?? "", /推荐系统/);
	assert.doesNotMatch(reading ?? "", /适配的寻访清单|打开完整档案/);
	assert.match(
		reading ?? "",
		/<button[^>]*ui-button-outdent-end[^>]*>[\s\S]*?预览简历/,
	);
	assert.doesNotMatch(reading ?? "", /href="\/api\/resumes\/src-sample-2"/);
	assert.match(sidebar ?? "", /寻访清单/);
	assert.match(sidebar ?? "", /适配的寻访清单 · 2/);
	assert.match(sidebar ?? "", /已在清单/);
	assert.match(text(sidebar ?? ""), /联系记录 · 1/);
	assert.match(sidebar ?? "", /ui-tag-color-info[^>]*>推进中<\/span>/);
	assert.match(sidebar ?? "", /divide-y divide-border-secondary/);
	assert.equal(buttons(sidebar ?? "", "fill").includes("登记联系"), false);
	assert.match(sidebar ?? "", /aria-label="登记联系"/);
	const [firstSource] = SAMPLE_SOURCES;
	assert.ok(firstSource);
	const embedded = renderToStaticMarkup(
		<Routed url="/p/ext-sample-01">
			<ResumeSources
				embedPreview
				items={[
					...SAMPLE_SOURCES,
					{
						...firstSource,
						id: "src-sample-1",
						filename: "林示例-历史版.pdf",
						latest: false,
					},
				]}
				personId={SAMPLE_EXTERNAL_PERSON.personId}
			/>
		</Routed>,
	);
	assert.match(embedded, /ui-tabs-list-rounded/);
	assert.match(embedded, /<iframe[^>]*src="\/api\/resumes\/src-sample-2"/);
});

test("单选框预览同时展示列表行的已选与未选状态", () => {
	const page = "components/radio";
	const Page = PAGES[page];
	const html = renderToStaticMarkup(
		<PreviewStateContext value={previewState(page)}>
			<Page />
		</PreviewStateContext>,
	);
	const rows = [
		...html.matchAll(
			/<label[^>]*class="[^"]*ui-radio-row[^"]*"[^>]*>([\s\S]*?)<\/label>/g,
		),
	];
	assert.deepEqual(
		rows.map(([, row]) => row?.match(/aria-checked="(true|false)"/)?.[1]),
		["true", "false", "false"],
	);
});

describe("导出名", () => {
	test("每页的导出名都是它源文件里的导出；没写源文件的页在组件库里找", async () => {
		const root = resolve(import.meta.dirname, "..");
		const library = readdirSync(resolve(root, "src/components/ui"))
			.filter((file) => file.endsWith(".tsx"))
			.map((file) => `src/components/ui/${file}`);
		for (const page of catalog.flatMap((module) => module.pages)) {
			if (!page.name) continue;
			const files = page.source ?? library;
			const exported = new Set<string>();
			for (const file of files)
				for (const key of Object.keys(await import(resolve(root, file))))
					exported.add(key);
			for (const name of page.name.split(" · "))
				assert.ok(
					exported.has(name),
					`${page.id} 的 ${name} 不是 ${files.join("、")} 的导出`,
				);
		}
	});
});

describe("产品图标", () => {
	test("图标页的词表和页面代码里的 lucide 导入一一对应", () => {
		const imported = new Set<string>();
		const root = resolve(import.meta.dirname, "../src");
		for (const file of readdirSync(root, { recursive: true })) {
			if (typeof file !== "string" || !/\.tsx?$/.test(file)) continue;
			if (file.startsWith("components/ui/")) continue;
			const source = readFileSync(resolve(root, file), "utf8");
			for (const [, names] of source.matchAll(
				/import\s*\{([^}]+)\}\s*from\s*"lucide-react"/g,
			)) {
				for (const name of (names ?? "").split(",")) {
					const clean = name.trim().replace(/^type\s+/, "");
					if (clean && !clean.startsWith("Lucide"))
						imported.add(clean.replace(/Icon$/, ""));
				}
			}
		}
		assert.deepEqual(
			[...imported].sort(),
			PRODUCT_ICONS.map(([name]) => name).sort(),
		);
	});
});
