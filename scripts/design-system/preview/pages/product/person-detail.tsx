import { useState } from "react";
import { PersonActions } from "#/components/person-actions";
import {
	type PersonData,
	PersonDetail,
	type PersonScene,
} from "#/components/person-detail";
import { PersonTitle } from "#/components/person-summary";
import { NavHeaderTitle } from "#/components/ui/app-layout";
import { PaneHeader } from "#/routes/s/$turnId/-components/pane-header";
import { countedOf } from "#/routes/s/$turnId/-lib/claim-lines";
import { Control, Controls } from "../../kit/controls";
import { DocPage } from "../../kit/page";
import { Segmented } from "../../kit/segmented";
import { Stage } from "../../kit/stage";
import { Routed } from "../../routed";
import { useSampleTouches } from "../../samples/contacts";
import { evidenceOf } from "../../samples/people";
import {
	SAMPLE_EXTERNAL_PERSON,
	SAMPLE_TODAY,
	samplePerson,
} from "../../samples/person";
import { LATEST_TURN_ID } from "../../samples/thread";

/*
 * 一个人的详情（`src/components/person-detail.tsx`）：抽屉、搜索右栏和完整档案共用的内容。
 * 这一页只画内容和页头，外壳（宽度、关闭、上一位下一位）见「查看详情」和「人的详情」两页。
 */

type Case = "external" | "employee" | "list" | "search";

const CASES: { label: string; value: Case }[] = [
	{ label: "外部候选人", value: "external" },
	{ label: "在职员工", value: "employee" },
	{ label: "从清单打开", value: "list" },
	{ label: "从搜索打开", value: "search" },
];

/** 每种入口看哪个人、带什么场景。 */
function caseOf(
	value: Case,
	touches: ReturnType<typeof useSampleTouches>,
): { data: PersonData | null; scene?: PersonScene } {
	switch (value) {
		case "external":
			return { data: samplePerson(SAMPLE_EXTERNAL_PERSON.personId, touches) };
		case "employee":
			return { data: samplePerson("T0101") };
		case "list":
			return {
				data: samplePerson(SAMPLE_EXTERNAL_PERSON.personId, touches),
				scene: { canEdit: true, kind: "list", listId: "sample-list" },
			};
		case "search":
			return {
				data: samplePerson("T0101"),
				scene: {
					counted: countedOf(evidenceOf("T0101")),
					kind: "search",
					turnIds: [LATEST_TURN_ID],
				},
			};
	}
}

function Playground() {
	const [value, setValue] = useState<Case>("external");
	const touches = useSampleTouches();
	const { data, scene } = caseOf(value, touches);
	return (
		<div className="flex flex-col gap-4">
			<Controls>
				<Control label="入口">
					<Segmented<Case> onChange={setValue} options={CASES} value={value} />
				</Control>
			</Controls>
			<Stage className="items-stretch">
				{data && (
					<div className="mx-auto w-full max-w-(--container-detail-wide)">
						<PaneHeader
							right={<PersonActions owner={data.owner} person={data.person} />}
							title={
								<NavHeaderTitle as="h2">
									<PersonTitle person={data.person} />
								</NavHeaderTitle>
							}
						/>
						<div className="px-4 pt-4 pb-6">
							<PersonDetail
								data={data}
								key={value}
								scene={scene}
								today={SAMPLE_TODAY}
							/>
						</div>
					</div>
				)}
			</Stage>
		</div>
	);
}

export function PersonDetailPage() {
	return (
		<Routed url={`/data/${SAMPLE_EXTERNAL_PERSON.personId}`}>
			<DocPage
				facts={[
					"抽屉、搜索右栏、完整档案共用",
					"清单和搜索各多一样",
					"页签不写条数",
				]}
				rules={{
					notes: [
						"外壳只定宽度、怎么关和上一位下一位；页头左边是 PersonTitle（名字、员工的工号和复制钮），右边先放 PersonActions（登记联系、加入清单）。",
						"概要第一行是 roleLine：员工写「部门 · 岗位 · 职级」，外部候选人写「公司 · 岗位」；下面的属性用 Descriptions，名字和状态表、筛选维度同一个字。",
						"从清单打开时概要下面多一块这份清单里的阶段和备注，谁最近改的只在气泡里；从搜索打开时履历里算数的段铺底。",
						"页签：履历总在；联系记录、简历原件属于外部候选人（员工有记录时也有）；面试记录有记录才有；寻访清单总在，推荐加入的清单只在这里。",
						"完整档案把同样几块排成两栏，有原件时履历可以和原件左右对照。",
					],
					usage: `<PersonDetail\n  data={data}\n  today={today}\n  scene={{ kind: "list", listId, canEdit }}\n/>\n<PersonProfile data={data} today={today} />`,
				}}
				sections={[
					{
						children: <Playground />,
						id: "person-detail",
						title: "人员详情",
					},
				]}
			/>
		</Routed>
	);
}
