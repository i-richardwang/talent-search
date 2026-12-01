import { useState } from "react";
import { Segmented } from "#/components/ui/segmented";
import { PageHeader } from "#/routes/-components/page-header";
import {
	Person,
	PersonNotFound,
	PersonPending,
} from "#/routes/s/$turnId/-components/person";
import { SidePanel } from "#/routes/s/$turnId/-components/side-panel";
import type { PersonDetail } from "#/search/result";
import { Routed } from "../../routed";
import { useSampleTouches } from "../../samples/contacts";
import { experiencesOf, PEOPLE, resultOf } from "../../samples/people";
import { LATEST_TURN_ID } from "../../samples/thread";
import { SAMPLE_EXTERNAL_PERSON, SAMPLE_SOURCES } from "../product/talent-pool";
import { Shell } from "./home";

/*
 * 人的详情：`src/routes/s/$turnId/-components/person.tsx` 的三种内容（详情、换人途中、
 * 找不到），数据换成样例里的在职员工与外部候选人。搜索结果页那一页的右栏也用这里的
 * `PersonPane`。
 */

const EXTERNAL_TIMELINE: PersonDetail["timeline"] = [
	{
		id: 901,
		kind: "external",
		startDate: "2023-04-01",
		endDate: null,
		company: "示例云科技",
		department: "",
		departmentPath: "",
		companyMeta: null,
		title: "资深推荐算法工程师",
		seqL1: "",
		seqL2: "",
		seqL3: "",
		seqInferredL1: "技术",
		seqInferredL2: "算法",
		level: "",
		description:
			"负责内容分发精排与多目标融合建模，带领 4 人小组完成在线推理耗时优化 35%。",
		months: 44,
		mainIndustries: ["云计算"],
	},
	{
		id: 902,
		kind: "external",
		startDate: "2020-07-01",
		endDate: "2023-03-31",
		company: "示例数据公司",
		department: "",
		departmentPath: "",
		companyMeta: null,
		title: "算法工程师",
		seqL1: "",
		seqL2: "",
		seqL3: "",
		seqInferredL1: "技术",
		seqInferredL2: "算法",
		level: "",
		description: "负责冷启动召回特征构建与离线评测体系建设。",
		months: 33,
		mainIndustries: ["企业服务"],
	},
];

/** 样例里一个人的详情；工号不在样例里就是找不到。 */
export function PersonPane({ personId }: { personId: string }) {
	const touches = useSampleTouches();
	if (personId === SAMPLE_EXTERNAL_PERSON.personId) {
		return (
			<Person
				evidence={[]}
				person={SAMPLE_EXTERNAL_PERSON}
				lists={{
					members: [{ id: "sample-list", name: "平台技术负责人" }],
					matches: [],
				}}
				sources={SAMPLE_SOURCES}
				timeline={EXTERNAL_TIMELINE}
				touches={touches}
			/>
		);
	}
	const person = PEOPLE.find((row) => row.personId === personId);
	if (!person) return <PersonNotFound />;
	const result = resultOf(personId);
	return (
		<Person
			evidence={result?.evidence ?? []}
			person={person}
			timeline={experiencesOf(personId)}
		/>
	);
}

type State = "loaded" | "pending" | "missing";

const CANDIDATES = [...PEOPLE, SAMPLE_EXTERNAL_PERSON];

/**
 * 人的详情单独成页：产品外壳的内容卡片里，产品的右栏放在正中，页头右端是切换状态和
 * 候选人的控件。
 */
export function DetailPage() {
	const [personId, setPersonId] = useState(SAMPLE_EXTERNAL_PERSON.personId);
	const [state, setState] = useState<State>("loaded");
	return (
		<Routed url={`/s/${LATEST_TURN_ID}/p/${personId}`}>
			<Shell>
				<PageHeader
					right={
						<div className="flex flex-wrap items-center gap-2">
							<Segmented<State>
								aria-label="状态"
								onChange={setState}
								options={[
									{ label: "详情", value: "loaded" },
									{ label: "换人途中", value: "pending" },
									{ label: "找不到", value: "missing" },
								]}
								size="small"
								value={state}
							/>
							<Segmented<string>
								aria-label="候选人"
								onChange={setPersonId}
								options={CANDIDATES.map((e) => ({
									label: e.name,
									value: e.personId,
								}))}
								size="small"
								value={personId}
							/>
						</div>
					}
					title="人的详情"
				/>
				<div className="flex min-h-0 flex-1 justify-center">
					<SidePanel
						conversation={null}
						detail={
							state === "loaded" ? (
								<PersonPane personId={personId} />
							) : state === "pending" ? (
								<PersonPending />
							) : (
								<PersonNotFound />
							)
						}
					/>
				</div>
			</Shell>
		</Routed>
	);
}
