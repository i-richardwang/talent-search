import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import type { SeqPair } from "#/capabilities/corpus/align";
import type { ExperienceRow } from "#/capabilities/corpus/pipeline";
import { answerChat, seed, setup } from "./fixture";

const teardown = await setup();
after(teardown);

const { experienceAnswers, evaluateExtraction: extract } = await import(
	"../scripts/evaluation/corpus"
);
async function align(
	rows: ExperienceRow[],
	tree: SeqPair[],
	report: () => void,
) {
	const answers = await experienceAnswers("align", rows, tree, report);
	return rows.map((row, i) => alignmentOf(row, tree, answers[i]));
}
const { alignmentOf, conform, systemPrompt } = await import(
	"#/capabilities/corpus/align"
);
const { SYSTEM: EXTRACT_SYSTEM } = await import(
	"#/capabilities/corpus/extract"
);
const { UNEMPLOYED } = await import("#/capabilities/corpus/pipeline");

const quiet = () => {};
const tree: SeqPair[] = [
	["技术", "算法"],
	["运营", "渠道运营"],
];

function segment(row: Partial<ExperienceRow>): ExperienceRow {
	return {
		emp_id: "E1",
		kind: "internal",
		unemployed: false,
		start_date: "2019-01-01",
		end_date: "2020-01-01",
		company: "",
		department: "",
		department_path: "",
		company_meta: null,
		title: "",
		seq_l1: "",
		seq_l2: "",
		seq_l3: "",
		level: "",
		description: "",
		months: 12,
		...row,
	};
}

function corpus(...external: [string, string][]): ExperienceRow[] {
	return [
		segment({
			department: "平台技术部",
			title: "算法工程师",
			seq_l1: "技术",
			seq_l2: "算法",
		}),
		segment({
			department: "渠道部",
			title: "渠道运营",
			seq_l1: "运营",
			seq_l2: "渠道运营",
		}),
		segment({
			department: "渠道部",
			title: "实习生",
			seq_l1: "运营",
			seq_l2: "",
		}),
		...external.map(([title, description]) =>
			segment({
				kind: "external",
				unemployed: title === UNEMPLOYED,
				company: "云枢智能",
				title,
				description,
			}),
		),
	];
}

describe("序列树", () => {
	test("全公司使用同一份现行目录，历史登记和当前人才库的人群不决定可选序列", async () => {
		await seed([
			{
				personId: "TREE",
				name: "合成甲",
				segments: [{ months: 1, seqL1: "历史", seqL2: "旧岗位" }],
			},
		]);
		const { deriveStandard } = await import(
			"#/capabilities/corpus/derive-standard"
		);
		const { pool } = await import("#/platform/db");
		await pool.query(
			"insert into sequence_catalog values ('运营','渠道运营'), ('技术','算法')",
		);
		assert.deepEqual((await deriveStandard(pool)).tree, tree);
	});

	test("提示词把每一对都列出来", () => {
		const prompt = systemPrompt([
			["技术", "算法"],
			["运营", "渠道运营"],
		]);
		assert.ok(prompt.includes("算法（技术）"));
		assert.ok(prompt.includes("渠道运营（运营）"));
	});
});

describe("校验", () => {
	const tree: [string, string][] = [["技术", "算法"]];

	test("树上的一行，前后空白不算数", () => {
		assert.deepEqual(conform({ seq: " 算法（技术） " }, tree), [
			"技术",
			"算法",
		]);
	});

	test("两级均空是合法的无法对齐", () => {
		assert.deepEqual(conform({ seq: "" }, tree), ["", ""]);
	});

	test("序列名保留登记字面，不折叠全半角", () => {
		assert.deepEqual(
			conform({ seq: "算法Ｂ（技术Ａ）" }, [["技术Ａ", "算法Ｂ"]]),
			["技术Ａ", "算法Ｂ"],
		);
	});

	test("无效回答与合法的无法对齐分开", () => {
		for (const raw of [
			{ seq: "推荐（技术）" },
			{ seq: "技术" },
			{ seq: 9 },
			{ l1: "技术", l2: "算法" },
			"算法（技术）",
			null,
		])
			assert.equal(conform(raw, tree), null);
	});
});

describe("对齐", () => {
	test("独立选择对齐模型，未配置时沿用抽取模型，抽取不受影响", async () => {
		const original = process.env.ALIGN_MODEL;
		const rows = corpus(["模型分工样例", "合成经历描述"]);
		const restore = answerChat((system, _prompt, request) => {
			if (system === EXTRACT_SYSTEM)
				return {
					items: [
						{
							text: request.model === "fake" ? "数据分析" : "错误模型",
							depth: "做过",
						},
					],
				};
			return {
				seq:
					request.model === "align-fake" ? "算法（技术）" : "渠道运营（运营）",
			};
		});
		try {
			for (const [model, expected] of [
				[undefined, "渠道运营"],
				[" align-fake ", "算法"],
				[" ", "渠道运营"],
			] as const) {
				if (model === undefined) delete process.env.ALIGN_MODEL;
				else process.env.ALIGN_MODEL = model;
				assert.equal((await align(rows, tree, quiet)).at(-1)?.[1], expected);
				assert.deepEqual((await extract(rows, quiet)).at(-1), {
					status: "done",
					value: { items: [{ text: "数据分析", engagement: "做过" }] },
				});
			}
		} finally {
			if (original === undefined) delete process.env.ALIGN_MODEL;
			else process.env.ALIGN_MODEL = original;
			restore();
		}
	});

	test("登记的全角序列名可以原样对齐", async () => {
		const rows = [
			segment({ seq_l1: "技术Ａ", seq_l2: "算法Ｂ" }),
			segment({ kind: "external", title: "全角序列对齐样例" }),
		];
		const restore = answerChat(() => ({ seq: "算法Ｂ（技术Ａ）" }));
		try {
			assert.equal(
				(await align(rows, [["技术Ａ", "算法Ｂ"]], quiet))[1]?.[1],
				"算法Ｂ",
			);
		} finally {
			restore();
		}
	});

	for (const [label, answer] of [
		["树外序列", { seq: "推荐（技术）" }],
		["只有一级", { seq: "技术" }],
		["跨行组合", { seq: "渠道运营（技术）" }],
	] as const) {
		test(`${label}当场拒收、重答一次，改对了就用；两次都不对记成未能对齐`, async () => {
			const rows = corpus(["算法工程师", `${label}重试样例`]);

			let calls = 0;
			let corrected = true;
			const restore = answerChat(() => {
				calls++;
				return calls === 1 || !corrected ? answer : { seq: "算法（技术）" };
			});
			try {
				assert.equal((await align(rows, tree, quiet)).at(-1)?.[1], "算法");
				assert.equal(calls, 2);
				corrected = false;
				assert.equal((await align(rows, tree, quiet)).at(-1), null);
				assert.equal(calls, 4, "一段经历最多问两次");
			} finally {
				restore();
			}
		});
	}

	test("只问入职前的非待业段，结果写进推断的两列", async () => {
		const rows = corpus(
			["推荐算法工程师", "负责召回"],
			[UNEMPLOYED, ""],
			["厨师", ""],
		);
		const asked: string[] = [];
		const restore = answerChat((_system, prompt) => {
			asked.push(prompt);
			return prompt.includes("推荐") ? { seq: "算法（技术）" } : { seq: "" };
		});
		const out = await align(rows, tree, quiet);
		restore();

		assert.equal(asked.length, 2);
		assert.deepEqual(
			out.map((row) => [row?.[0], row?.[1]]),
			[
				["", ""],
				["", ""],
				["", ""],
				["技术", "算法"],
				["", ""],
				["", ""],
			],
		);
		assert.deepEqual(
			rows.slice(3).map((row) => row.seq_l1),
			["", "", ""],
		);
	});

	test("树是空的时候不请求端点", async () => {
		const rows = corpus(["算法工程师", ""]).filter(
			(row) => row.kind === "external",
		);
		const restore = answerChat(() => {
			throw new Error("不该打端点");
		});
		const out = await align(rows, [], quiet);
		restore();

		assert.deepEqual(
			out.map((row) => row?.[0]),
			[""],
		);
	});

	test("岗位、公司、描述都一样的段只问一次，各段拿到同一个结果", async () => {
		const rows = corpus(["数据分析师", ""], ["数据分析师", ""], ["厨师", ""]);
		let asked = 0;
		const restore = answerChat((_system, prompt) => {
			asked++;
			return { seq: prompt.includes("数据分析师") ? "算法（技术）" : "" };
		});
		const out = await align(rows, tree, quiet);
		restore();
		assert.equal(asked, 2);
		assert.deepEqual(out.slice(3), [
			["技术", "算法"],
			["技术", "算法"],
			["", ""],
		]);
	});
});
