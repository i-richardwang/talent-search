/** 导出文件读回验证：文本类型、列顺序、证据与名次。全部使用合成数据。 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import readExcelFile from "read-excel-file/node";
import { exportName, exportWorkbook } from "#/lib/export";
import { evidenceText } from "#/routes/s/$turnId/-lib/evidence";
import type { Pick } from "#/routes/s/$turnId/-lib/picks";
import type { ClaimBasis } from "#/search/result";
import { evidence } from "./rows";

const pick = (over: Partial<Pick> = {}): Pick => ({
	personId: "synthetic-1",
	empId: "T0001",
	accessKey: "0".repeat(32),
	recentCompany: "",
	talentType: "在职员工",
	name: "林岚",
	dept: "算法平台",
	title: "算法工程师",
	level: "P6",
	rank: 1,
	evidence: ["序列 技术 · 算法 · 公司内 2.3 年", null],
	...over,
});

const basis = (over: Partial<ClaimBasis> = {}): ClaimBasis => ({
	months: 27,
	endDate: null,
	segments: 1,
	...over,
});

async function read(picks: Pick[], names: string[], evidence: boolean) {
	const file = await exportWorkbook(picks, names, evidence);
	const sheets = await readExcelFile(Buffer.from(await file.arrayBuffer()));
	return sheets[0]?.data ?? [];
}

describe("导出的工作簿", () => {
	test("内外混搜导出保留同一列顺序，候选人以最近任职展示", async () => {
		const rows = await read(
			[
				pick(),
				pick({
					personId: "outside",
					empId: null,
					talentType: "外部候选人",
					dept: "",
					level: "",
					rank: 2,
					recentCompany: "合成公司",
					title: "合成岗位",
				}),
			],
			[],
			false,
		);
		assert.deepEqual(rows[2], [
			2,
			null,
			"林岚",
			null,
			"合成岗位",
			null,
			"外部候选人",
			"合成公司",
			null,
			null,
			null,
		]);
	});

	test("清单导出保留外部跟进日期与个人备注的文本类型", async () => {
		const rows = await read(
			[
				pick({
					talentType: "外部候选人",
					intent: "开放可聊",
					touched: "2026-11-12",
					follow: "2026-12-01",
					note: "=合成备注",
				}),
			],
			[],
			false,
		);
		assert.deepEqual(rows[0]?.slice(8), [
			"求职状态",
			"最近联系",
			"下次跟进",
			"个人备注",
		]);
		assert.deepEqual(rows[1]?.slice(8), [
			"开放可聊",
			"2026-11-12",
			"2026-12-01",
			"=合成备注",
		]);
	});
	test("清单导出包含推进阶段与跟进人列并保留文本类型", async () => {
		const rows = await read(
			[
				pick({
					talentType: "外部候选人",
					intent: "推进中",
					touched: "2026-11-12",
					follow: "2026-12-01",
					stage: "跟进中",
					ownerName: "=负责人甲",
					note: "跟进中",
				}),
				pick({
					personId: "emp-1",
					talentType: "在职员工",
					stage: "已推进",
					ownerName: "",
					note: "",
				}),
			],
			[],
			false,
		);
		assert.deepEqual(rows[0]?.slice(8), [
			"求职状态",
			"最近联系",
			"下次跟进",
			"推进阶段",
			"跟进人",
			"个人备注",
		]);
		assert.deepEqual(rows[1]?.slice(8), [
			"推进中",
			"2026-11-12",
			"2026-12-01",
			"跟进中",
			"=负责人甲",
			"跟进中",
		]);
		assert.deepEqual(rows[2]?.slice(8), [
			null,
			null,
			null,
			"已推进",
			null,
			null,
		]);
	});
	test("固定八列，条件一条一列，空证据为空格", async () => {
		const rows = await read([pick()], ["算法", "推荐"], true);
		assert.deepEqual(rows[0], [
			"序号",
			"工号",
			"姓名",
			"部门",
			"岗位",
			"职级",
			"人才类型",
			"最近公司",
			"算法",
			"推荐",
		]);
		assert.deepEqual(rows[1], [
			1,
			"T0001",
			"林岚",
			"算法平台",
			"算法工程师",
			"P6",
			"在职员工",
			null,
			"序列 技术 · 算法 · 公司内 2.3 年",
			null,
		]);
	});
	test("序号为数字，所有原文按文本保存，不解释公式、不改写工号", async () => {
		const name = '=HYPERLINK("https://example.invalid","合成")';
		const text = '他说 "带过, 一个团队"\n然后走了';
		const rows = await read(
			[
				pick({
					rank: 7,
					empId: "0000123",
					name,
					dept: "+123",
					title: "-123",
					level: "@text",
					evidence: [text],
				}),
			],
			["=1+1"],
			true,
		);
		assert.deepEqual(rows[1], [
			7,
			"0000123",
			name,
			"+123",
			"-123",
			"@text",
			"在职员工",
			null,
			text,
		]);
		assert.equal(rows[0]?.[8], "=1+1");
	});
	test("不要证据时只导出固定列", async () => {
		const rows = await read([pick()], ["算法"], false);
		assert.equal(rows[0]?.length, 8);
		assert.equal(rows[1]?.length, 8);
	});
	test("清单文件名保留名称并清理路径分隔符与非法字符", () => {
		const day = new Date(2026, 8, 10);
		assert.equal(
			exportName('  合成岗位 /\\:*?"<>|备选  ', day),
			"合成岗位 备选-2026-09-10.xlsx",
		);
		assert.equal(exportName("/:*?", day), "人才搜索-2026-09-10.xlsx");
	});
	test("文件名带日期", () => {
		assert.equal(
			exportName(undefined, new Date(2026, 8, 10)),
			"人才搜索-2026-09-10.xlsx",
		);
	});
});

describe("单元格里的证据", () => {
	test("和屏幕上那一行说的是同一件事", () => {
		const text = evidenceText(evidence({ route: "title" }), basis());
		assert.equal(text, "岗位 算法工程师 · 云梯物流 · 公司内 2.3 年");
	});

	test("一段外部经历写它的来源，多段时写累计", () => {
		const text = evidenceText(
			evidence({ kind: "external" }),
			basis({ endDate: "2021-06-30" }),
		);
		assert.match(text, /外部 2\.3 年$/);
		assert.match(
			evidenceText(evidence({ kind: "external" }), basis({ segments: 2 })),
			/累计 2\.3 年$/,
		);
	});
});
