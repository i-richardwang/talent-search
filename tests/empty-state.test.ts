import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseQuery } from "#/capabilities/search/query-syntax";
import { STRONG_ROUTES } from "#/kernel/experience";
import { internalWordsIn } from "#/kernel/internal-words";
import type { EmptyReason } from "#/kernel/search/empty";
import {
	type Claim,
	legacyCondition,
	type QueryCondition,
	rolesOf,
	withIds,
	withStrongRoutes,
} from "#/kernel/search/query";
import type { Composer } from "#/routes/-components/mode-select";
import {
	type EmptyNext,
	emptyState,
	type NoListReason,
} from "#/routes/s/$turnId/-lib/empty-state";
import {
	CLEARED_FILTERS,
	type View,
} from "#/routes/s/$turnId/-lib/view-params";

const MECHANISM = /加分|必须|强度|停用这一项|范围过大/;

function run(
	reason: NoListReason | ((conditions: QueryCondition[]) => NoListReason),
	query = "",
	{
		composer = "sentence",
		ai = true,
		legacy = [],
		verify = true,
		pick = "next",
	}: {
		composer?: Composer;
		ai?: boolean;
		legacy?: string[];
		verify?: boolean;
		/** 点哪一个按钮。 */
		pick?: "next" | "also";
	} = {},
) {
	const conditions = [
		...parseQuery(query),
		...withIds(legacy.map((label) => legacyCondition({ label }))),
	];
	let changed: Partial<View> | undefined;
	let revised: QueryCondition[] | undefined;
	let said: string | undefined;
	let looked = 0;

	const copy = emptyState(
		typeof reason === "function" ? reason(conditions) : reason,
		{
			composer,
			conditions,
			onChange: (next) => {
				changed = next;
			},
			onReviseQuery: (next) => {
				revised = next;
			},
			...(ai && {
				onSay: (text: string) => {
					said = text;
				},
			}),
			...(verify && {
				onVerifyMore: () => {
					looked++;
				},
			}),
		},
	);
	const picked = copy[pick];
	if (picked?.kind === "act") picked.onClick();
	const shown = [copy.title, copy.hint, label(copy.next), label(copy.also)];
	assert.doesNotMatch(shown.join(""), MECHANISM);
	assert.deepEqual(internalWordsIn(shown.join("\n")), []);
	return { ...copy, conditions, changed, revised, said, looked };
}

const label = (next: EmptyNext | null | undefined) =>
	next?.kind === "act" ? next.label : "";

const widest =
	(...labels: string[]) =>
	(conditions: QueryCondition[]): NoListReason => ({
		kind: "overflowEvidence",
		conditions: rolesOf({ conditions }).claims.filter((c) =>
			labels.includes(c.label),
		),
	});

const together: EmptyReason = { kind: "unmet", nobody: [] };

const nobody =
	(...labels: string[]) =>
	(conditions: QueryCondition[]): EmptyReason => ({
		kind: "unmet",
		nobody: conditions
			.filter((c) => labels.some((l) => c.label.includes(l)))
			.map((c) => c.id),
	});

describe("有一项在人才库里就没有人", () => {
	test("标题说人才库里没有；还有别的要求时一键去掉它再找，不用 AI", () => {
		const s = run(nobody("兽医"), "算法,兽医,+产品");
		assert.equal(s.title, "人才库里没有符合「兽医」的人");
		assert.equal(label(s.next), "去掉「兽医」再找");
		const off = s.revised?.filter((c) => c.off).map((c) => c.label);
		assert.deepEqual(off, ["兽医"], "只去掉没有人的那一项");
		assert.equal(s.said, undefined);
	});

	test("职级、学校这类条件没有人也一样", () => {
		const s = run(nobody("北京大学"), "department:增长中心,school:北京大学");
		assert.match(s.title, /^人才库里没有符合「.*北京大学」的人$/);
		assert.match(label(s.next), /^去掉「.*」再找$/);
	});

	test("几项都没有人时按钮说「这几项」", () => {
		const s = run(nobody("兽医", "潜水"), "算法,兽医,潜水");
		assert.equal(s.title, "「兽医」「潜水」在人才库里都没有符合的人");
		assert.equal(label(s.next), "去掉这几项再找");
	});

	test("只有这一项要求：去掉就什么都不剩，请 HR 换个说法", () => {
		const s = run(nobody("兽医"), "兽医,+产品");
		assert.deepEqual(s.next, {
			kind: "say",
			example: "换个说法，或把「兽医」说得宽一点",
		});
		assert.equal(s.revised, undefined);
	});
});

describe("每一项都有人，只是没有人同时符合", () => {
	test("标题点名是哪几项；按钮替 HR 对 AI 说「符合其中一项就行」", () => {
		const s = run(together, "算法,后端,+产品");
		assert.equal(s.title, "没有人同时符合：算法、后端");
		assert.equal(label(s.next), "符合其中一项就行");
		assert.match(s.said ?? "", /算法、后端符合其中一项就行/);
		assert.equal(s.revised, undefined, "「或者」要 AI 改写成一条，不是改强度");
	});

	test("只有职级、部门这类条件凑不到一起，也是同一句话", () => {
		const s = run(together, "department:增长中心,school:北京大学");
		assert.match(s.title, /^没有人同时符合：/);
		assert.equal(label(s.next), "符合其中一项就行");
	});

	test("没配 AI 服务时没有谁能改写，不给按钮", () => {
		const s = run(together, "算法,后端", { ai: false });
		assert.equal(s.next, null);
	});

	test("只有一项要求，人都被排除了：说是排除拦下的", () => {
		const s = run(together, "算法,-实习");
		assert.equal(s.title, "符合「算法」的人都被排除了");
		assert.equal(s.next?.kind, "say");
	});

	test("只剩加分时一项决定去留的都没有：是人才库里还没有人", () => {
		const s = run(together, "+算法");
		assert.equal(s.title, "人才库里还没有人");
		assert.equal(s.next, null);
	});
});

describe("找到的人太多", () => {
	const STRONG_ONLY = "只看写在岗位、任职与技能上的";
	const strong = {
		kind: "in",
		col: "route",
		hit: true,
		values: [...STRONG_ROUTES],
	};

	test("由 HR 决定要不要收窄：只看写在岗位、任职与技能上的，其余条件与说法都不动", () => {
		const s = run(widest("经理"), "算法,经理");
		assert.equal(s.title, "「经理」太常见，找到的人太多");
		assert.equal(label(s.next), STRONG_ONLY);
		const [algorithm, manager] = s.conditions;
		assert.deepEqual(s.revised, [algorithm, { ...manager, predicate: strong }]);
		assert.equal(s.changed, undefined, "筛选不是病因");
	});

	test("还有别的条件：也可以一键去掉太宽的那一项", () => {
		const s = run(widest("经理"), "算法,经理", { pick: "also" });
		assert.equal(label(s.also), "去掉「经理」再找");
		const off = s.revised?.filter((c) => c.off).map((c) => c.label);
		assert.deepEqual(off, ["经理"], "只去掉太宽的那一项");
		const several = run(widest("经理", "沟通"), "算法,经理,沟通");
		assert.equal(label(several.also), "去掉这几项再找");
	});

	test("太宽的就是全部条件：去掉就什么都不剩，另一条路是请 HR 说得具体些", () => {
		const s = run(widest("经理"), "经理");
		assert.equal(label(s.next), STRONG_ONLY);
		assert.equal(s.also?.kind, "say");
		assert.equal(s.revised?.length, 1);
	});

	test("已经限定过写在哪一处、或本来就不按字面找的，不再给这个按钮", () => {
		const [algorithm, manager] = parseQuery("算法,经理");
		assert.ok(algorithm && manager);
		const reading = { ...manager, seek: { patterns: [], criterion: "能带人" } };
		for (const wide of [withStrongRoutes(manager), reading]) {
			const handlers = {
				composer: "sentence" as const,
				onChange: () => {},
				onReviseQuery: () => {},
			};
			const overflow = (conditions: QueryCondition[]) =>
				emptyState(
					{ kind: "overflowEvidence", conditions: [wide as Claim] },
					{ ...handlers, conditions },
				);
			assert.equal(label(overflow([algorithm, wide]).next), "去掉「经理」再找");
			assert.equal(overflow([wide]).next?.kind, "say");
			assert.equal(overflow([wide]).also, undefined);
		}
	});

	test("条件树已经卡在节点上限时不再给收窄按钮，免得改出超限条件", () => {
		const [manager] = parseQuery("经理");
		assert.ok(manager);
		const maxed: QueryCondition = {
			...manager,
			predicate: {
				kind: "or",
				items: Array.from({ length: 199 }, (_, i) => ({
					kind: "compare" as const,
					col: "title",
					op: "=" as const,
					value: `岗位${i}`,
				})),
			},
		};
		const state = emptyState(
			{ kind: "overflowEvidence", conditions: [maxed as Claim] },
			{
				composer: "sentence",
				conditions: [maxed],
				onChange: () => {},
				onReviseQuery: () => {},
			},
		);
		assert.equal(state.next?.kind, "say");
		assert.equal(state.also, undefined);
	});

	test("只有职级这类条件、人太多：请 HR 补充一句", () => {
		const s = run({ kind: "overflowPopulation" });
		assert.equal(s.title, "找到的人太多，列不出来");
		assert.equal(s.next?.kind, "say");
	});
});

describe("条件全被停用", () => {
	test("一键开回来，而且是改查询不是改视图", () => {
		const s = run({ kind: "allDisabled" }, "~渠道运营,~+带团队");
		assert.equal(s.title, "搜索条件都停用了");
		assert.deepEqual(
			s.revised,
			parseQuery("渠道运营,+带团队"),
			"启用要保住原来的强度",
		);
		assert.equal(s.changed, undefined, "改条件不是改视图");
	});

	test("启用不是重写：取值一个都不能少", () => {
		const s = run({ kind: "allDisabled" }, "~大模型/多模态,~+带团队/带项目");
		assert.deepEqual(s.revised, parseQuery("大模型/多模态,+带团队/带项目"));
	});
});

describe("旧条件换不成现在的写法", () => {
	const reason = { kind: "allLegacy" } as const;
	const legacy = ["校名很长", "岗位名很长"];

	test("全是旧条件：替 HR 按名称请 AI 重新整理，不把它们当条件启用", () => {
		const s = run(reason, "", { legacy });
		assert.equal(s.title, "旧条件已停用");
		assert.equal(label(s.next), "重新整理条件");
		assert.match(s.said ?? "", /校名很长、岗位名很长/);
		assert.equal(s.revised, undefined);
	});

	test("不能对话时没有按钮：请 HR 重新填", () => {
		for (const composer of ["keyword", "sentence"] as const) {
			const s = run(reason, "", { legacy, composer, ai: false });
			assert.equal(s.title, "旧条件已停用");
			assert.equal(s.next?.kind, "say");
			assert.equal(s.revised, undefined);
		}
	});

	test("和 HR 自己停用的混在一起：全部启用只启用后者", () => {
		const s = run({ kind: "allDisabled" }, "~渠道运营", { legacy });
		assert.deepEqual(
			s.revised?.map((c) => [c.label, c.off]),
			[
				["渠道运营", undefined],
				["校名很长", "legacy"],
				["岗位名很长", "legacy"],
			],
		);
	});
});

describe("读过的人都不符", () => {
	const allExcluded = (remaining: number): EmptyReason => ({
		kind: "allExcluded",
		excluded: 150,
		remaining,
	});

	test("后面还有人没看：接着看下一批，也能先看看不符的人", () => {
		const s = run(allExcluded(1200), "算法");
		assert.equal(s.title, "核验过的 150 人都不符合");
		assert.match(s.hint, /还有 1,200 人没看/);
		assert.equal(label(s.next), "接着看");
		assert.equal(s.looked, 1);
		assert.equal(s.changed, undefined);
		assert.equal(label(s.also), "查看 150 人不符");
	});

	test("都看过了，或现在不能核验：请 HR 把要求说得宽一点，仍能看不符的人", () => {
		for (const s of [
			run(allExcluded(0), "算法"),
			run(allExcluded(1200), "算法", { verify: false }),
		]) {
			assert.equal(s.next?.kind, "say");
			assert.equal(s.looked, 0);
			assert.equal(s.also?.kind, "act");
		}
	});

	test("查看不符的人只换看哪一份名单，条件与筛选都不动", () => {
		const s = run(allExcluded(0), "算法", { pick: "also" });
		assert.deepEqual(s.changed, { excluded: true });
		assert.equal(s.revised, undefined);
	});
});

describe("其余情形", () => {
	test("对话没有搜索条件时，可以补充需求", () => {
		const s = run({ kind: "noConditions" });
		assert.equal(s.title, "当前没有搜索条件");
		assert.match(s.hint, /在对话里说说/);
		assert.ok(s.next?.kind === "say" && s.next.example);
	});

	test("筛选太窄：一键清掉全部筛选", () => {
		assert.deepEqual(run({ kind: "filtered" }).changed, CLEARED_FILTERS);
	});
});

describe("没开启 AI 时不叫人说话，下一步仍是改条件", () => {
	const typed = { composer: "keyword", ai: false } as const;

	test("几项没人同时符合：请 HR 去掉一项", () => {
		const s = run(together, "算法,渠道运营", typed);
		assert.match(s.hint, /去掉其中一项/);
		assert.equal(s.next, null);
		assert.equal(s.said, undefined);
	});

	test("有一项没有人符合：说出是哪一项，一键按其余的找", () => {
		const s = run(nobody("兽医"), "算法,兽医", typed);
		assert.equal(s.title, "人才库里没有符合「兽医」的人");
		assert.deepEqual(s.revised, parseQuery("算法,~兽医"));
	});

	test("没有条件：说在上方填", () => {
		assert.match(
			run({ kind: "noConditions" }, "", typed).hint,
			/在上方填一个经历或技能/,
		);
	});
});
