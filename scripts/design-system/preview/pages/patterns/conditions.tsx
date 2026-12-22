import { useState } from "react";
import { Block } from "#/components/ui/block";
import { Button } from "#/components/ui/button";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { DIM_KEYS, DIMENSIONS } from "#/kernel/dimensions";
import { ALL_MODULES } from "#/kernel/modules";
import {
	type ExperienceFields,
	PERSON_FIELDS,
	personCondition,
} from "#/kernel/search/fields";
import { KEYWORD_LABEL } from "#/kernel/search/keywords";
import {
	labelsInSentence,
	MODES,
	type QueryCondition,
} from "#/kernel/search/query";
import { FilterBar } from "#/routes/s/$turnId/-components/filter-bar";
import { QueryChips } from "#/routes/s/$turnId/-components/query-chips";
import { filterFields, textFilters } from "#/routes/s/$turnId/-lib/filters";
import type { View } from "#/routes/s/$turnId/-lib/view-params";
import { DocPage } from "../../kit/page";
import { Example, ExampleGrid, Stage } from "../../kit/stage";
import {
	BIG_COMPANY,
	CONDITIONS,
	EXCLUDE_INTERN,
	experience,
	LEGACY,
	RECOMMEND,
	TEAM,
} from "../../samples/conditions";
import { FACETS } from "../../samples/people";

const START: QueryCondition[] = [...CONDITIONS, EXCLUDE_INTERN];

const LOOKS: [name: string, condition: QueryCondition | null, note: string][] =
	[
		[
			"must",
			experience({ what: ["推荐系统"] }),
			"必须：默认强度，不写强度，填充底",
		],
		[
			"must · 多个取值",
			RECOMMEND,
			"几个取值里符合一个就行，名字照实写成「A 或 B」",
		],
		["boost", TEAM, "加分：描边，标签后跟一个灰色的「加分」，满足的人排在前面"],
		[
			"exclude",
			EXCLUDE_INTERN,
			"排除：描边，标签后跟一个灰色的「排除」，有这样经历的人不进名单",
		],
		[
			"off · user",
			{ ...TEAM, off: "user" },
			"自己停用：虚线边、字退成次要色、眼睛图标，重新启用后强度不变",
		],
		[
			"off · legacy",
			LEGACY,
			"旧条件：升级后读不出原来的内容，只留名称；没有菜单，只能删除，或在对话里重新说一遍",
		],
		[
			"person",
			personCondition({ mode: "boost", field: "education", atLeast: "硕士" }),
			"人的条件：学历、职级这类按档比，「及以上」比档高",
		],
	];

function sentenceOf(conditions: readonly QueryCondition[]) {
	const on = conditions.filter((c) => !c.off);
	return on.length > 0 ? labelsInSentence(on) : "没有启用的条件";
}

function Playground() {
	const [conditions, setConditions] = useState<QueryCondition[]>(START);
	const [view, setView] = useState<View>({});
	const fields = filterFields(FACETS, view, ALL_MODULES);
	const texts = textFilters(view);
	const change = (next: Partial<View>) =>
		setView((old) => ({ ...old, ...next }));
	return (
		<div className="flex flex-col gap-4">
			<Stage
				className="items-stretch"
				footer={
					<>
						<span>搜索条件：{sentenceOf(conditions)}</span>
						<Button
							onClick={() => setConditions(START)}
							size="small"
							type="text"
						>
							还原
						</Button>
					</>
				}
			>
				<QueryChips conditions={conditions} onChange={setConditions} />
			</Stage>
			<Stage
				className="items-stretch p-0"
				footer={<span>筛选只换这次名单的看法，不改搜索条件</span>}
			>
				<div className="flex flex-col gap-3 p-4">
					<FilterBar fields={fields} onChange={change} textFilters={texts} />
					<p className="text-fg-secondary text-xs leading-5">
						筛选在名单正上方，条件那一排的下面；点开一维，每一项后面写着选了之后还剩几个人。
					</p>
				</div>
			</Stage>
		</div>
	);
}

function Looks() {
	const [rows, setRows] = useState(LOOKS.map(([, c]) => c));
	return (
		<Block className="overflow-hidden" variant="outlined">
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>强度与状态</TableHead>
						<TableHead>条件</TableHead>
						<TableHead>说明</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{LOOKS.map(([name, , note], i) => {
						const one = rows[i];
						return (
							<TableRow key={name}>
								<TableCell className="whitespace-nowrap font-mono text-xs">
									{name}
								</TableCell>
								<TableCell>
									{one ? (
										<QueryChips
											conditions={[one]}
											onChange={(next) =>
												setRows((old) =>
													old.map((c, j) => (j === i ? (next[0] ?? c) : c)),
												)
											}
										/>
									) : null}
								</TableCell>
								<TableCell className="text-fg-secondary text-xs">
									{note}
								</TableCell>
							</TableRow>
						);
					})}
				</TableBody>
			</Table>
		</Block>
	);
}

const IN_CONDITIONS: readonly string[] = [
	...PERSON_FIELDS,
	...(["companyTag", "kind"] satisfies (keyof ExperienceFields)[]),
];

const SPLIT: [dimension: string, where: string][] = [
	...Object.values(KEYWORD_LABEL).map((label): [string, string] => [
		label,
		"逐项填写，或在需求里说",
	]),
	["累计年限", "逐项填写（每项经历分别累计），或在需求里说"],
	...DIM_KEYS.map((key): [string, string] => [
		DIMENSIONS[key].label,
		IN_CONDITIONS.includes(key)
			? "筛选栏；需求里说到时也写成搜索条件"
			: "筛选栏",
	]),
];

function Split() {
	return (
		<Block className="overflow-hidden" variant="outlined">
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>维</TableHead>
						<TableHead>从哪里设</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{SPLIT.map(([dimension, where]) => (
						<TableRow key={dimension}>
							<TableCell className="whitespace-nowrap font-medium">
								{dimension}
							</TableCell>
							<TableCell className="text-fg-secondary">{where}</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</Block>
	);
}

function Usage() {
	const [conditions, setConditions] = useState<QueryCondition[]>(CONDITIONS);
	const [view, setView] = useState<View>({
		level: ["L7"],
		company: ["某甲科技"],
	});
	const fields = filterFields(FACETS, view, ALL_MODULES);
	return (
		<ExampleGrid>
			<Example
				description="多条条件可以逐条删除。只剩一条时，仍可打开菜单调整强度或停用。"
				title="直接改条件"
			>
				<div className="flex flex-col gap-3">
					<QueryChips conditions={conditions} onChange={setConditions} />
					<span className="text-fg-secondary text-xs">
						{sentenceOf(conditions)}
					</span>
				</div>
			</Example>
			<Example
				description="筛过的一维铺上底色、写出选了什么，菜单末尾有「清除」；公司、学校这类名称条件没有候选，只能看见和清掉。计数都是人。"
				title="已经筛过的名单"
			>
				<FilterBar
					fields={fields}
					onChange={(next) => setView((old) => ({ ...old, ...next }))}
					textFilters={textFilters(view)}
				/>
			</Example>
			<Example
				description="累计年限是一类经历加起来多久，经历时长是单段多久：两件事各有各的标签，不合并。"
				title="累计与单段"
			>
				<QueryChips conditions={[BIG_COMPANY]} onChange={() => {}} />
			</Example>
		</ExampleGrid>
	);
}

export function ConditionsPage() {
	return (
		<DocPage
			facts={[`${MODES.length} 种强度`, "可停用", "名单上方的筛选"]}
			rules={{
				notes: [
					"强度写成字：必须是默认，不写；加分、排除跟在标签后面，和写进句子里的「（加分）」同一个说法。停用按条件记着，下次整理原样保留；旧条件只剩名称，不能启用。",
					"条件之间是「且」、同一个人；一项里的几个取值是「或」且同权。",
					"改条件会在当前对话中追加一轮。筛选只改变当前名单的视图，浏览器后退可撤销。",
					"逐项填写只放填词的维，有限取值的维只在筛选栏：同一维不在两处出现。",
					"累计年限（搜索条件）和经历时长（筛选）不是一件事，各有各的标签。",
					"筛选的计数单位是人；多选的维是菜单里的勾选项，单选的维是单选项，最前面是「不限」。",
				],
				usage: `<QueryChips conditions={spec.conditions} onChange={revise} />\n<FilterBar\n  fields={filterFields(facets, view)}\n  onChange={updateView}\n  textFilters={textFilters(view)}\n/>`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "试用" },
				{ children: <Looks />, id: "appearance", title: "强度与停用" },
				{ children: <Split />, id: "split", title: "条件与筛选的分工" },
				{ children: <Usage />, id: "usage", title: "使用场景" },
			]}
		/>
	);
}
