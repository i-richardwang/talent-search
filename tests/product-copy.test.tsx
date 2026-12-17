import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AttemptFault } from "#/capabilities/search/attempt-fault";
import { emptyFacets } from "#/capabilities/search/result";
import { TouchForm } from "#/components/person-touches";
import {
	permissionsFor,
	ViewerPermissions,
} from "#/components/viewer-permissions";
import { abilitiesOf } from "#/kernel/auth";
import { internalWordsIn } from "#/kernel/internal-words";
import { ALL_MODULES } from "#/kernel/modules";
import type { Condition } from "#/kernel/search/condition";
import { conditionLabel } from "#/kernel/search/condition-label";
import { HomeScreen } from "#/routes/-components/home-screen";
import { ZeroState } from "#/routes/-components/zero-state";
import { StaticRecents } from "#/routes/-lib/recents";
import {
	IncompleteNotice,
	incompleteText,
	NotCompleted,
} from "#/routes/s/$turnId/-components/completeness";
import { QueryHeader } from "#/routes/s/$turnId/-components/query-header";
import { ResultList } from "#/routes/s/$turnId/-components/result-list";
import { ResultHeader } from "#/routes/s/$turnId/-components/result-state";
import type { Picks } from "#/routes/s/$turnId/-lib/picks";
import { compiledClaim, person } from "./conditions";
import { visibleText } from "./render";
import { routed } from "./routed";

const seen = (node: ReactNode) => visibleText(renderToStaticMarkup(node));

const NO_PICKS: Picks = {
	clear: () => {},
	picked: new Map(),
	pointAt: () => false,
	remove: () => {},
	rows: [],
	setShown: () => {},
	shownIds: [],
	shownPicked: [],
	toggle: () => {},
};

describe("产品文案使用常规 SaaS 语言", () => {
	test("AI 整理先收纪要，编辑已有联系直接显示字段", () => {
		const form = (edit: boolean) =>
			seen(
				<ViewerPermissions
					value={permissionsFor({
						admin: false,
						touchAssist: true,
						copilot: false,
						abilities: abilitiesOf(
							{ role: "user", poolAccess: "operate" },
							ALL_MODULES,
						),
						id: "test-viewer",
					})}
				>
					<TouchForm
						draft={async (text, touched) => ({ notes: text, touched })}
						initial={edit ? { notes: "电话初聊", touched: null } : undefined}
						save={async () => {}}
					/>
				</ViewerPermissions>,
			);
		assert.match(form(false), /AI 整理纪要.*手动填写.*整理为联系记录/);
		assert.doesNotMatch(form(false), /保存联系记录/);
		assert.match(form(true), /联系日期.*联系备注.*保存修改/);
		assert.doesNotMatch(form(true), /整理为联系记录/);
	});
	test("条件使用稳定的人话，不把存储值露给最近搜索", () => {
		assert.deepEqual(
			[
				conditionLabel(person("level", ["P7", "P8"])),
				conditionLabel(person("education", "硕士")),
				conditionLabel(person("recruitment", "社招")),
				conditionLabel(person("school", "清华")),
			],
			["当前职级 · P7", "学历 · 硕士", "招聘渠道 · 社招", "学校 · 清华"],
		);
		const claim: Condition = {
			about: "experience",
			mode: "must",
			what: ["增长", "用户增长"],
			company: ["字节"],
			companyTag: ["大厂"],
			kind: "external",
			minMonths: 24,
		};
		assert.equal(
			conditionLabel(claim),
			"外部经历 · 大厂 · 字节 · 增长 · 2 年以上",
		);
		assert.equal(
			conditionLabel({ about: "experience", mode: "boost", company: ["字节"] }),
			"字节",
		);
		assert.equal(
			conditionLabel({ about: "experience", mode: "must", what: ["算法"] }),
			"算法",
		);
	});

	test("AI 搜索首页聚焦输入框，并提供完整句子的示例", () => {
		const html = renderToStaticMarkup(
			<ZeroState error={null} mode="conversation" onQuery={() => true} />,
		);
		const text = visibleText(html);
		assert.match(html, /aria-placeholder="描述你要找的人，例如：[^"]+"/);
		assert.match(text, /做过.+、.+的人/);
		assert.doesNotMatch(text, /经历或技能/, "AI 搜索这一屏没有关键词的框");
	});

	test("首页在两种搜索方式中都列出今日跟进、待确认简历与进行中的清单", async () => {
		for (const asked of [undefined, "keyword"] as const) {
			const html = await routed(() => (
				<StaticRecents page={{ rows: [], next: null, total: 0 }}>
					<HomeScreen
						asked={asked}
						understanding
						error={null}
						onQuery={() => false}
						lists={[
							{
								id: "sample-list",
								name: "合成研发岗位",
								visibility: "private",
							},
						]}
						todos={{ follow: 1, imports: 2 }}
					/>
				</StaticRecents>
			));
			assert.match(html, /data-dashboard="true"/);
			assert.doesNotMatch(html, /限定范围/);
			assert.match(visibleText(html), /还有 2 份简历待确认/);
			assert.match(html, /href="[^"]*\/candidates\?[^"]*tab=imports/);
			assert.match(visibleText(html), /今天要跟进 1 人/);
			assert.match(html, /href="[^"]*\/follow-ups"/);
			assert.match(visibleText(html), /进行中的寻访清单.*合成研发岗位/);
			assert.doesNotMatch(
				visibleText(html),
				/合成研发岗位\s*\d+\s*人/,
				"清单卡片不写人数",
			);
			assert.match(html, /href="[^"]*lists\/sample-list"/);
		}
	});
	test("关键词首页一维一行，不给说话的框", () => {
		const html = renderToStaticMarkup(
			<ZeroState error={null} mode="keyword" onQuery={() => true} />,
		);
		const text = visibleText(html);
		assert.doesNotMatch(html, /<textarea/);
		for (const label of ["经历或技能", "公司", "部门", "学校", "累计年限"])
			assert.match(text, new RegExp(label));
	});

	test("结果数量使用中性状态，不暴露检索术语", () => {
		const text = seen(<ResultHeader order="evidence" total={12} wait={null} />);
		assert.match(text, /12\s*人/);
		assert.match(text, /按匹配度排序/);
	});

	const beforeResults = async (fault: AttemptFault | null) =>
		visibleText(
			await routed(() => (
				<ResultList
					canMore={false}
					personId={undefined}
					failure={fault && { fault, onRetry: () => {} }}
					growing={false}
					wait={null}
					mode="conversation"
					onChange={() => {}}
					onEditQuery={() => {}}
					onMore={() => {}}
					onReviseQuery={() => {}}
					outcome={{
						order: "evidence",
						claims: [],
						results: [],
						facets: emptyFacets(),
						total: 0,
						empty: null,
					}}
					picks={NO_PICKS}
					spec={{ conditions: [] }}
					turnId="t"
				/>
			)),
		);

	test("尚无结果时不声称没有搜索条件，也不报零人", async () => {
		assert.doesNotMatch(
			await beforeResults(null),
			/没有搜索条件|搜不了|0\s*人/,
		);
	});

	test("理解失败必须说出来，并且给出一步可执行的动作，不画成空名单", async () => {
		const text = await beforeResults("unanswered");
		assert.match(text, /没能理解这段需求/);
		assert.match(text, /重试/);
		assert.match(text, /换个说法/);
		assert.doesNotMatch(text, /没有符合|0\s*人/);
	});

	test("AI 服务连不上、报错时不怪这段描述，也不叫人换说法", async () => {
		for (const fault of ["unreachable", "rejected"] as const) {
			const text = await beforeResults(fault);
			assert.match(text, /这句需求已经记下/);
			assert.doesNotMatch(text, /换个说法|没能理解/);
			assert.match(text, /重试/);
			assert.match(text, /改用关键词搜索/, "不经过 AI 的那条路照样能用");
		}
		assert.match(await beforeResults("unreachable"), /AI 服务暂时连不上/);
		assert.match(await beforeResults("rejected"), /AI 服务出了问题/);
	});

	test("AI 搜索没开启时不给重试：重试也一样", async () => {
		const text = await beforeResults("unconfigured");
		assert.match(text, /AI 搜索还没开通/);
		assert.doesNotMatch(text, /重试/);
		assert.match(text, /用关键词搜索/);
	});

	test("等条件出来时名单抬头只有用户自己那句话，不重复说在整理", () => {
		const text = seen(<QueryHeader title="做过线下渠道运营、带过团队的人" />);
		assert.match(text, /做过线下渠道运营、带过团队的人/);
		assert.doesNotMatch(text, /整理/);
	});

	test("一个人都没有时不显示人数", () => {
		const text = seen(
			<ResultList
				canMore={false}
				personId={undefined}
				failure={null}
				growing={false}
				wait={null}
				mode="conversation"
				onChange={() => {}}
				onEditQuery={() => {}}
				onMore={() => {}}
				onReviseQuery={() => {}}
				picks={NO_PICKS}
				outcome={{
					order: "evidence",
					claims: [compiledClaim("量子炼金")],
					results: [],
					facets: emptyFacets(),
					total: 0,
					empty: { kind: "unmet", nobody: [compiledClaim("量子炼金").id] },
				}}
				spec={{
					conditions: [
						{ about: "experience", mode: "must", what: ["量子炼金"] },
					],
				}}
				turnId="t1"
			/>,
		);
		assert.match(text, /人才库里没有符合「量子炼金」的人/);
		assert.doesNotMatch(text, /0\s*人/);
		assert.doesNotMatch(text, /按证据排序/);
	});

	test("AI 还在补人、名单上一个人都没有：只说在做什么，不抢先说没有这样的人", () => {
		const text = seen(
			<ResultList
				canMore={false}
				personId={undefined}
				failure={null}
				growing={false}
				wait={{ list: "keep", phase: "completing", since: null }}
				mode="conversation"
				onChange={() => {}}
				onEditQuery={() => {}}
				onMore={() => {}}
				onReviseQuery={() => {}}
				picks={NO_PICKS}
				outcome={{
					order: "evidence",
					claims: [compiledClaim("量子炼金")],
					results: [],
					facets: emptyFacets(),
					total: 0,
					empty: { kind: "unmet", nobody: [] },
				}}
				spec={{
					conditions: [
						{ about: "experience", mode: "must", what: ["量子炼金"] },
					],
				}}
				turnId="t1"
			/>,
		);
		assert.match(text, /正在补充符合条件的人…/);
		assert.doesNotMatch(text, /没有找到符合|0\s*人/);
	});

	test("名单还没列全时说列到了哪一档职级；最高一档也没列全就不说职级", () => {
		const covered = incompleteText({ above: "P7" });
		const open = incompleteText({ above: null });
		assert.equal(
			covered,
			"已列出 P7 及以上的，更低职级的还没找完。补充职级、部门等条件可以找得更准。",
		);
		assert.equal(open, "名单还没列全。补充职级、部门等条件可以找得更准。");
		assert.deepEqual(internalWordsIn(covered + open), []);
		assert.equal(
			seen(<IncompleteNotice incomplete={{ above: "P7" }} />),
			covered,
		);
	});

	test("名单还没列全时给「继续找」；没有谁能接着找时不给", () => {
		assert.match(
			seen(
				<IncompleteNotice incomplete={{ above: "P7" }} onContinue={() => {}} />,
			),
			/找得更准。\s*继续找$/,
		);
		assert.doesNotMatch(
			seen(<IncompleteNotice incomplete={{ above: "P7" }} />),
			/继续找/,
		);
	});

	test("补人没成：说名单可能不完整和哪个环节出了问题，能重试的给重试", () => {
		const text = seen(<NotCompleted fault="unreachable" onRetry={() => {}} />);
		assert.match(text, /名单可能不完整：AI 服务暂时连不上/);
		assert.match(text, /重试/);
		assert.doesNotMatch(
			seen(<NotCompleted fault="unconfigured" onRetry={() => {}} />),
			/重试/,
		);
	});
});
