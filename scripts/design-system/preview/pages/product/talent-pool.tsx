import { useState } from "react";
import { PersonSections } from "#/components/person-sections";
import { ResumeSources } from "#/components/resume-sources";
import { TouchFields } from "#/components/touch-fields";
import { Block } from "#/components/ui/block";
import { Segmented } from "#/components/ui/segmented";
import { type Touch, touchSchema } from "#/ingestion/touch";
import type { PersonDetail } from "#/search/result";
import { Control, Controls } from "../../kit/controls";
import { DocPage } from "../../kit/page";
import { Example, ExampleGrid, Stage } from "../../kit/stage";
import { Routed } from "../../routed";
import { useSampleTouches } from "../../samples/contacts";

export const SAMPLE_EXTERNAL_PERSON: PersonDetail["person"] = {
	personId: "ext-sample-01",
	empId: null,
	talentType: "外部候选人",
	touchIntent: "开放可聊",
	lastTouchedAt: "2026-11-18",
	nextFollowUpAt: "2026-12-20",
	recentCompany: "示例云科技",
	recentTitle: "资深推荐算法工程师",
	pools: ["外部人才池", "技术中心储备池"],
	name: "林示例",
	curDept: "",
	curTitle: "",
	curSeqL1: "",
	curSeqL2: "",
	curSeqL3: "",
	curLevel: "",
	hireDate: null,
	educationLevel: "硕士",
	school: "示例大学",
	schoolTier: "",
	overseasEducated: null,
	recruitment: "",
};

export const SAMPLE_SOURCES = [
	{
		id: "src-sample-2",
		filename: "林示例-2026最新版.pdf",
		uploader: "演示管理员",
		pool_id: "external",
		pool: "外部人才池",
		day: "2026-11-18",
		contacts: {
			phone: "13800000001",
			email: "sample@example.invalid",
			wechat: "lin_sample",
		},
		periods: [
			{
				company: "示例云科技",
				title: "资深推荐算法工程师",
				start: "2023-04",
				end: "至今",
			},
			{
				company: "示例数据公司",
				title: "算法工程师",
				start: "2020-07",
				end: "2023-03",
			},
		],
		can_remove: true,
		latest: true,
	},
];

function DetailPlayground() {
	const touches = useSampleTouches();
	const [variant, setVariant] = useState<"pane" | "drawer">("pane");
	return (
		<div className="flex flex-col gap-4">
			<Controls>
				<Control>
					<Segmented<"pane" | "drawer">
						aria-label="详情容器"
						onChange={setVariant}
						options={[
							{ label: "工作台右栏", value: "pane" },
							{ label: "数据页抽屉", value: "drawer" },
						]}
						size="small"
						value={variant}
					/>
				</Control>
			</Controls>
			<Stage className="items-stretch">
				<div className="mx-auto flex w-full max-w-lg flex-col gap-5">
					<PersonSections
						hasSources
						person={SAMPLE_EXTERNAL_PERSON}
						touches={touches}
						career={<p>示例云科技 · 资深推荐算法工程师</p>}
						files={
							<ResumeSources
								items={SAMPLE_SOURCES}
								personId={SAMPLE_EXTERNAL_PERSON.personId}
								variant={variant}
							/>
						}
					/>
				</div>
			</Stage>
		</div>
	);
}

function TouchFormDemo({ initial }: { initial: Touch }) {
	const [value, setValue] = useState<Touch>(initial);
	const parsed = touchSchema.safeParse(value);
	return (
		<div className="w-full max-w-lg">
			<Block padding={16} variant="outlined">
				<TouchFields
					error={parsed.error?.issues[0]?.message}
					onChange={setValue}
					value={value}
				/>
			</Block>
		</div>
	);
}

export function TalentPoolPage() {
	return (
		<Routed url="/data/ext-sample-01">
			<DocPage
				facts={["跨池共享联系流水", "简历原件与联系方式", "两处详情容器对齐"]}
				rules={{
					notes: [
						"详情默认显示履历。在名片下登记联系会打开联系记录并展开表单。",
						"求职状态使用 Tag 呈现，编辑与删除动作收纳在右上角 ActionIcon，低频移除动作放进下拉菜单。",
						"联系记录字段自带纵向布局与跟进日期就地校验红框，不套空壳 Form。",
					],
					usage: `<PersonSections hasSources={sources.length > 0} person={person} touches={touches} career={career} files={files} />`,
				}}
				sections={[
					{
						children: <DetailPlayground />,
						id: "detail-blocks",
						title: "详情区块（联系记录与简历原件）",
					},
					{
						children: (
							<ExampleGrid>
								<Example
									description="登记联系和上传时附带的联系记录共用同一组字段。"
									title="正常填写"
								>
									<TouchFormDemo
										initial={{
											touched: "2026-11-28",
											intent: "积极看机会",
											nextFollowUp: "2026-12-15",
											notes:
												"已确认对核心算法岗位有兴趣，下周安排业务负责人初步交流。",
										}}
									/>
								</Example>
								<Example
									description="下次跟进日期早于联系日期时，红框直接落在跟进日期框上。"
									title="日期倒置校验"
								>
									<TouchFormDemo
										initial={{
											touched: "2026-11-28",
											intent: "开放可聊",
											nextFollowUp: "2026-11-20",
											notes: "",
										}}
									/>
								</Example>
							</ExampleGrid>
						),
						id: "touch-fields",
						title: "表单字段与就地校验",
					},
				]}
			/>
		</Routed>
	);
}
