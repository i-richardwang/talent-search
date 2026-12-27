import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import type { PersonData } from "#/components/person-detail";
import { ResumePreview, ResumeSources } from "#/components/resume-sources";
import { abilitiesOf } from "#/kernel/auth";
import { ALL_MODULES } from "#/kernel/modules";
import { PersonProfilePage } from "#/routes/p/$personId";
import { Person } from "#/routes/s/$turnId/-components/person";
import { PAGES } from "../scripts/design-system/preview/pages";
import { PRODUCT_ICONS } from "../scripts/design-system/preview/pages/foundations/icons";
import { type RootData, Routed } from "../scripts/design-system/preview/routed";
import {
	SAMPLE_EXTERNAL_PERSON,
	SAMPLE_OWNER,
	SAMPLE_PERSON_LISTS,
	SAMPLE_SOURCES,
	SAMPLE_TODAY,
} from "../scripts/design-system/preview/samples/person";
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

test("详情预览先显示履历，联系记录、面试记录、原件和清单各有页签，不写条数", () => {
	const page = "layouts/detail";
	const Page = PAGES[page];
	const html = renderToStaticMarkup(
		<PreviewStateContext value={previewState(page)}>
			<Page />
		</PreviewStateContext>,
	);
	assert.deepEqual(tabLabels(html), [
		"履历",
		"联系记录",
		"面试记录",
		"简历原件",
		"寻访清单",
	]);
	assert.match(text(html), /任职经历/);
	assert.doesNotMatch(text(html), /首次加微信建立联系/);
});

const sample = (over: Partial<PersonData> = {}): PersonData => ({
	person: SAMPLE_EXTERNAL_PERSON,
	owner: SAMPLE_OWNER,
	educations: [],
	interviews: [],
	timeline: [],
	sources: SAMPLE_SOURCES,
	touches: [],
	lists: SAMPLE_PERSON_LISTS,
	...over,
});

const pane = (data: PersonData, root?: Partial<RootData>) =>
	renderToStaticMarkup(
		<Routed root={root} url="/s/sample/p/sample">
			<Person
				data={data}
				evidence={[]}
				today={SAMPLE_TODAY}
				turnIds={["sample"]}
			/>
		</Routed>,
	);

test("档案按人员类型和可见资料显示独立页签", () => {
	for (const [talentType, sources, expected] of [
		["在职员工", [], ["履历", "寻访清单"]],
		["在职员工", SAMPLE_SOURCES, ["履历", "简历原件", "寻访清单"]],
		["外部候选人", [], ["履历", "联系记录", "简历原件", "寻访清单"]],
	] as const) {
		const html = pane(
			sample({
				person: { ...SAMPLE_EXTERNAL_PERSON, talentType },
				sources: [...sources],
			}),
		);
		assert.deepEqual(tabLabels(html), [...expected]);
	}
});

test("页头是名字和一排图标按钮，概要用属性列表写跟进和联系方式", () => {
	const html = pane(sample());
	const header = html.match(/<header[^>]*>[\s\S]*?<\/header>/)?.[0] ?? "";
	const summary =
		html.split('aria-label="概要"')[1]?.split("</section>")[0] ?? "";
	assert.equal((header.match(/ui-button-variant-primary/g) ?? []).length, 0);
	for (const label of ["登记联系", "加入清单", "展开到完整档案", "关闭"])
		assert.match(header, new RegExp(`aria-label="${label}"`), label);
	assert.match(header, /href="\/p\/ext-sample-01"/);
	assert.doesNotMatch(header, /href="\/p\/ext-sample-01"[^>]*target="_blank"/);
	assert.match(text(header), new RegExp(SAMPLE_EXTERNAL_PERSON.name));
	assert.match(text(summary), /示例云科技 · 资深推荐算法工程师/);
	for (const label of [
		"求职意向",
		"下次跟进",
		"最近联系",
		"跟进人",
		"联系方式",
	])
		assert.match(text(summary), new RegExp(label), label);
	assert.doesNotMatch(text(summary), /人才池|可见/);
	assert.match(summary, />开放可聊</);
	assert.doesNotMatch(summary, /ui-tag-color-success/);
	assert.match(summary, /13800000001/);
	assert.match(summary, /lin_sample/);
	assert.doesNotMatch(
		summary,
		/示例大学|\/api\/resumes\/|可以加入的清单|登记联系|海外学历/,
	);
});

test("外部候选人名片只在可见资料全部限定组织时写出可见范围", () => {
	const [publicSource, techSource] = SAMPLE_SOURCES;
	assert.ok(publicSource?.visibility === "public");
	assert.ok(techSource?.visibility === "org");
	const productSource = {
		...techSource,
		id: "src-sample-product",
		org_path: "示例科技>产品中心",
	};
	const olderTechSource = { ...techSource, id: "src-sample-0", latest: false };
	const summaryOf = (sources: PersonData["sources"]) =>
		text(
			pane(sample({ sources }))
				.split('aria-label="概要"')[1]
				?.split("</section>")[0] ?? "",
		);
	for (const sources of [[publicSource], [publicSource, techSource]])
		assert.doesNotMatch(summaryOf(sources), /可见/);
	assert.match(summaryOf([techSource]), /可见范围仅技术中心可见/);
	assert.match(
		summaryOf([techSource, productSource, olderTechSource]),
		/可见范围仅技术中心、产品中心可见/,
	);
});

test("只读的账号和在职员工的页头没有登记联系，只有加入清单", () => {
	for (const talentType of ["在职员工", "外部候选人"] as const) {
		const html = pane(
			sample({ person: { ...SAMPLE_EXTERNAL_PERSON, talentType } }),
			{
				user: {
					id: "reader",
					name: "只读账号",
					username: "reader",
					admin: false,
					abilities: abilitiesOf(
						{ role: "user", poolAccess: "read" },
						ALL_MODULES,
					),
					touchAssist: false,
					copilot: false,
					orgs: ["示例科技"],
				},
			},
		);
		const header = html.match(/<header[^>]*>[\s\S]*?<\/header>/)?.[0] ?? "";
		assert.match(header, /aria-label="加入清单"/);
		assert.doesNotMatch(html, /登记联系|删除该份简历/);
	}
});

test("完整档案：名字只在页头出现一次，右栏是联系记录和寻访清单，登记联系只有页头一处", () => {
	const html = renderToStaticMarkup(
		<Routed url="/p/ext-sample-01">
			<PersonProfilePage
				data={sample({
					timeline: [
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
							companyMeta: null,
							mainIndustries: [],
							title: "资深推荐算法工程师",
							level: "",
							description: "负责精排模型优化。",
							seqL1: "",
							seqL2: "",
							seqL3: "",
							seqInferredL1: "技术",
							seqInferredL2: "算法",
							skills: [{ text: "推荐系统", engagement: "主导" }],
						},
					],
					touches: [
						{
							id: 1,
							author: "招聘专员",
							created: "2026-04-01",
							canEdit: false,
							touch: {
								touched: "2026-04-01",
								intent: "流程中",
								nextFollowUp: "2026-04-10",
								notes: "约好技术初面。",
							},
						},
					],
				})}
				today={SAMPLE_TODAY}
			/>
		</Routed>,
	);
	const [reading, sidebar] = html.split("<aside ");
	assert.equal(
		text(html).split(SAMPLE_EXTERNAL_PERSON.name).length - 1,
		1,
		"名字只出现一次",
	);
	assert.deepEqual(tabLabels(reading ?? ""), ["履历", "简历原件"]);
	assert.match(reading ?? "", /履历与原件对照/);
	assert.match(reading ?? "", /id="exp-901"/);
	assert.match(reading ?? "", /推荐系统/);
	assert.doesNotMatch(reading ?? "", /可以加入的清单|预览简历/);
	assert.match(sidebar ?? "", /寻访清单/);
	assert.match(sidebar ?? "", /可以加入的清单/);
	assert.match(text(sidebar ?? ""), /联系记录/);
	assert.match(text(sidebar ?? ""), /约好技术初面/);
	assert.doesNotMatch(text(sidebar ?? ""), /联系记录 · /);
	assert.equal(html.split('aria-label="登记联系"').length - 1, 1);
});

test("履历与原件对照的右栏：一行换版本、打开和下载，下面是原件", () => {
	const [firstSource] = SAMPLE_SOURCES;
	assert.ok(firstSource);
	const html = renderToStaticMarkup(
		<Routed url="/p/ext-sample-01">
			<ResumePreview
				items={[
					firstSource,
					{
						...firstSource,
						id: "src-sample-0",
						filename: "林示例-历史版.pdf",
						latest: false,
					},
				]}
			/>
		</Routed>,
	);
	assert.equal(tabLabels(html).length, 2);
	assert.match(html, /<iframe[^>]*src="\/api\/resumes\/src-sample-2"/);
	assert.equal(html.split('aria-label="下载"').length - 1, 1);
});

test("简历原件逐份列出：仅指定组织可见的标出组织，能删的才有删除按钮", () => {
	const html = renderToStaticMarkup(
		<Routed url="/p/ext-sample-01">
			<ResumeSources external items={SAMPLE_SOURCES} personId="ext-sample-01" />
		</Routed>,
	);
	const blocks = html.split("ui-block-outlined").slice(1);
	assert.equal(blocks.length, 2);
	const [publicSource, orgSource] = blocks;
	assert.doesNotMatch(text(publicSource ?? ""), /可见/);
	assert.match(text(orgSource ?? ""), /仅技术中心可见/);
	assert.match(publicSource ?? "", /aria-label="删除该份简历"/);
	assert.doesNotMatch(orgSource ?? "", /删除该份简历/);
	assert.match(html, /aria-label="上传新版简历"|上传新版简历/);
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
	test("目录里写的源文件都在仓库里", () => {
		const root = resolve(import.meta.dirname, "..");
		for (const page of catalog.flatMap((module) => module.pages))
			for (const file of page.source ?? [])
				assert.ok(existsSync(resolve(root, file)), `${page.id} 的 ${file}`);
	});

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

test("产品代码和产品样式不引用设计系统", () => {
	const root = resolve(import.meta.dirname, "../src");
	const violations: string[] = [];
	const hasDesignSystemText = (node: ts.Node): string | null => {
		if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
			return node.text.includes("design-system") ? node.text : null;
		if (ts.isTemplateExpression(node)) {
			const raw = node.getText();
			return raw.includes("design-system") ? raw : null;
		}
		return null;
	};
	for (const file of readdirSync(root, { recursive: true })) {
		if (typeof file !== "string" || !/\.(tsx?|css)$/.test(file)) continue;
		const content = readFileSync(resolve(root, file), "utf8");
		if (file.endsWith(".css")) {
			if (/(?:@import|url\s*\()\s*["']?[^"')]*design-system/.test(content))
				violations.push(`src/${file}`);
			continue;
		}
		const source = ts.createSourceFile(
			file,
			content,
			ts.ScriptTarget.Latest,
			true,
		);
		const visit = (node: ts.Node) => {
			if (
				(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
				node.moduleSpecifier
			) {
				const hit = hasDesignSystemText(node.moduleSpecifier);
				if (hit) violations.push(`src/${file}: ${hit}`);
			} else if (
				ts.isCallExpression(node) &&
				(node.expression.kind === ts.SyntaxKind.ImportKeyword ||
					(ts.isIdentifier(node.expression) &&
						node.expression.text === "require")) &&
				node.arguments[0]
			) {
				const hit = hasDesignSystemText(node.arguments[0]);
				if (hit) violations.push(`src/${file}: dynamic ${hit}`);
			} else if (
				ts.isImportTypeNode(node) &&
				ts.isLiteralTypeNode(node.argument)
			) {
				const hit = hasDesignSystemText(node.argument.literal);
				if (hit) violations.push(`src/${file}: type ${hit}`);
			}
			ts.forEachChild(node, visit);
		};
		visit(source);
	}
	assert.deepEqual(violations, []);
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
