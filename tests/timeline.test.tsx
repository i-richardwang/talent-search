import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Timeline } from "#/components/person-career";
import { type Segment, experience as seg } from "./rows";

const html = (rows: Segment[]) =>
	renderToStaticMarkup(<Timeline counted={new Set()} rows={rows} />);

describe("时间轴卡片内容", () => {
	const outside = seg({
		id: 2,
		kind: "external",
		description: "负责渠道拓展与团队管理。",
		seqL1: "",
		seqL2: "",
		seqL3: "",
		company: "某公司",
		department: "",
		departmentPath: "",
		companyMeta: { company_tag: "某档", nature: "某性质" },
		mainIndustries: ["某行业", "另一行业"],
	});

	test("员工的入职前经历标「外部」，显示日期、公司属性和自述", () => {
		const s = html([outside, seg()]);
		assert.equal(s.split("外部").length - 1, 1);
		assert.ok(s.includes("某档 · 某行业、另一行业 · 某性质"));
		assert.ok(s.includes("负责渠道拓展与团队管理。"));
	});

	test("公司内的段和外部候选人的段都不标「外部」", () => {
		assert.ok(!html([seg()]).includes("外部"));
		assert.ok(!html([outside]).includes("外部"));
	});

	test("读出的技能按投入档分行写在段下面", () => {
		const s = html([
			seg({
				skills: [
					{ text: "推荐系统", engagement: "主导" },
					{ text: "数据分析", engagement: "做过" },
				],
			}),
		]);
		assert.match(s, /主导[\s\S]*推荐系统[\s\S]*做过[\s\S]*数据分析/);
	});

	test("外部的段写的是推断的序列并标明；登记的序列照原样写", () => {
		const aligned = html([
			seg({
				kind: "external",
				seqL1: "",
				seqL2: "",
				seqL3: "",
				seqInferredL1: "技术",
				seqInferredL2: "算法",
			}),
		]);
		assert.ok(aligned.includes("技术 · 算法（推断）"));
		const unaligned = html([
			seg({ kind: "external", seqL1: "", seqL2: "", seqL3: "" }),
		]);
		assert.ok(!unaligned.includes("（推断）"));
		assert.ok(html([seg()]).includes("<span>技术 · 算法</span>"));
	});
});
