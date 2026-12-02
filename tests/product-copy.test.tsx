import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TouchForm } from "#/components/person-touches";
import { PoolPermissions } from "#/components/pool-permissions";
import { internalWordsIn } from "#/lib/internal-words";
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
import type { Condition } from "#/search/condition";
import { conditionLabel } from "#/search/condition-label";
import { emptyFacets } from "#/search/result";
import type { AttemptFault } from "#/server/turn";
import { compiledClaim, person } from "./conditions";
import { visibleText } from "./render";
import { routed } from "./routed";

const seen = (node: React.ReactNode) => visibleText(renderToStaticMarkup(node));

/** 这几条测的是文案，不是选择。一份谁也没选的就够。 */
const NO_PICKS: Picks = {
	clear: () => {},
	picked: new Map(),
	pickAll: () => {},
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
				<PoolPermissions value={{ assist: true, operate: true }}>
					<TouchForm
						draft={async (text, touched) => ({ notes: text, touched })}
						initial={edit ? { notes: "电话初聊", touched: null } : undefined}
						save={async () => {}}
					/>
				</PoolPermissions>,
			);
		assert.match(form(false), /AI 整理纪要.*手动填写.*整理为联系记录/);
		assert.doesNotMatch(form(false), /保存联系记录/);
		assert.match(form(true), /联系日期.*联系备注.*保存修改/);
		assert.doesNotMatch(form(true), /整理为联系记录/);
	});
	test("条件使用稳定的人话，不把存储值露给最近搜索", () => {
		// 关键词链的条件编译成查询时的标签：几个取值只写代表词
		assert.deepEqual(
			[
				conditionLabel(person("level", ["P7", "P8"])),
				conditionLabel(person("education", "硕士")),
				conditionLabel(person("recruitment", "社招")),
				conditionLabel(person("school", "清华")),
			],
			["当前职级 · P7", "学历 · 硕士", "招聘渠道 · 社招", "学校 · 清华"],
		);
		// 经历主张按表述顺序排列：什么时候、在哪一档、在哪、做过什么、多久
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

	test("限定人才池的首页在两种搜索方式中均显示可清除的范围", async () => {
		for (const asked of [undefined, "keyword"] as const) {
			const html = await routed(() => (
				<StaticRecents page={{ rows: [], next: null, total: 0 }}>
					<HomeScreen
						pool="示例池"
						clearPool={() => {}}
						asked={asked}
						understanding
						error={null}
						onQuery={() => false}
						lists={[
							{
								id: "sample-list",
								name: "合成研发岗位",
								description: "研发团队",
								members: 3,
								inProgress: 1,
								converted: 0,
								dueFollow: 1,
								stageCounts: {
									待评估: 2,
									待联系: 0,
									沟通中: 1,
									面试中: 0,
									已转化: 0,
									暂缓: 0,
								},
								visibility: "private",
								orgPath: null,
								ownerName: "演示账号",
								isOwner: true,
							},
						]}
						todos={{ follow: 1, imports: 0 }}
					/>
				</StaticRecents>
			));
			assert.match(html, /aria-label="移除 限定范围：示例池"/);
			assert.match(visibleText(html), /待跟进 1 人/);
			assert.match(visibleText(html), /进行中的寻访清单.*合成研发岗位.*3 人/);
			assert.match(html, /href="[^"]*lists\/sample-list"/);
			assert.doesNotMatch(html, /待确认简历/);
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
		// 数和单位挨着，中间不能插别的东西。不要求「共」字：它是名单的表头
		// （12 / 人 / 按匹配度排序），不是句子里的一截。
		assert.match(text, /12\s*人/);
		// 排序依据常驻：一张排过序的表必须说出自己按什么排，否则「从上往下看」
		// 这个动作没有依据。它不该只在结果被截断时才出现一次。
		assert.match(text, /按匹配度排序/);
	});

	/** 检索结果尚未就位时，名单一栏的文字。 */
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
					onAll={() => {}}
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
		/*
		 * 一句话只有模型能读成条件。它失败时记录停在「待理解」，名单那一列必须是
		 * 一条看得见的错误加一个下一步——不是一份空名单，空名单在这个界面里的
		 * 意思是「没有这样的人」。
		 */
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
		/*
		 * 「0 人」摆在空态上面是同一件事的第一遍，而这个判断留在调用点
		 * （result-list.tsx 的空态分支干脆不写表头），不是一条藏在 ResultHeader
		 * 里的守卫——所以它只能在这里有断言。
		 */
		const text = seen(
			<ResultList
				canMore={false}
				personId={undefined}
				failure={null}
				growing={false}
				wait={null}
				mode="conversation"
				onAll={() => {}}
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
		// 先确认画出来的确实是空态那一支：两条 doesNotMatch 在一片空白上也成立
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
				onAll={() => {}}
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
