import { useState } from "react";
import { PersonActions } from "#/components/person-actions";
import { PersonInterviews } from "#/components/person-interviews";
import { PersonOwner } from "#/components/person-owner";
import { PersonSections } from "#/components/person-sections";
import { PersonIdentity, PersonSummary } from "#/components/person-summary";
import { TouchFields } from "#/components/touch-fields";
import { Block } from "#/components/ui/block";
import { type Touch, touchSchema } from "#/ingestion/touch";
import { PageHeader } from "#/routes/-components/page-header";
import type { InterviewEntry, PersonDetail } from "#/search/result";
import type { PersonListData } from "#/server/sourcing-lists";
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
	major: "计算机科学与技术",
	graduationYear: 2020,
	schoolTier: "",
	overseasEducated: null,
	recruitment: "社招",
};

export const SAMPLE_SOURCES = [
	{
		id: "src-sample-2",
		source_kind: "pdf_resume" as const,
		has_file: true,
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

const SAMPLE_INTERVIEWS: InterviewEntry[] = [
	{
		id: 501,
		recruitment: "社招",
		jobTitle: "资深推荐算法工程师",
		jobSeqL1: "技术",
		jobSeqL2: "算法",
		targetLevel: "P7",
		appliedAt: "2025-09-10",
		endedAt: "2025-10-12",
		outcome: "通过未入职",
		outcomeReason: "HC冻结",
		overallScore: "4.5 / 5",
		evaluationMissing: false,
		rounds: [
			{
				id: 601,
				roundNo: 1,
				roundName: "一面",
				interviewedAt: "2025-09-18",
				result: "通过",
				roundScore: "4.6 / 5",
				dimensionScores: { 推荐架构: 4.7, 代码实现: 4.4, 业务理解: 4.5 },
				comment: "精排多目标建模与在线推理优化经验扎实，能清晰拆解延迟瓶颈。",
				strengths: "线上调优方法论完整，工程落地与指标归因清晰。",
				weaknesses: "",
				risks: "需确认新团队算力资源与晋升通道预期。",
			},
		],
	},
	{
		id: 502,
		recruitment: "校招",
		jobTitle: "算法工程师",
		jobSeqL1: "技术",
		jobSeqL2: "算法",
		targetLevel: "P6",
		appliedAt: "2024-03-01",
		endedAt: "2024-03-10",
		outcome: "未面试",
		outcomeReason: "候选人暂缓",
		overallScore: "",
		evaluationMissing: true,
		rounds: [],
	},
];

export const SAMPLE_PERSON_LISTS: PersonListData = {
	members: [
		{
			id: "sample-list",
			name: "平台技术负责人",
			stage: "待评估",
			visibility: "private",
			isOwner: true,
			canRemove: true,
		},
	],
	matches: [
		{
			listId: "sample-platform",
			listName: "平台算法负责人",
			turnId: "sample-platform-turn",
			status: "matched",
			labels: ["推荐算法"],
			inList: false,
		},
		{
			listId: "sample-list",
			listName: "平台技术负责人",
			turnId: "sample-tech-turn",
			status: "candidate",
			labels: ["技术管理"],
			inList: true,
		},
	],
};

function DetailPlayground() {
	const touches = useSampleTouches();
	const person = SAMPLE_EXTERNAL_PERSON;
	const owner = {
		id: "sample-admin",
		name: "演示管理员",
		assignedAt: "2026-12-01T00:00:00Z",
		activeProtection: true,
		canClaim: false,
		canTransfer: true,
		canRelease: true,
	};
	return (
		<Stage className="items-stretch">
			<div className="mx-auto w-full max-w-lg">
				<PageHeader
					right={
						<PersonActions
							owner={owner}
							person={person}
							sources={SAMPLE_SOURCES}
							linkToProfile
						/>
					}
					title={<PersonIdentity person={person} />}
				/>
				<div className="flex flex-col gap-4 px-4 pt-4">
					<PersonSummary
						owner={owner}
						person={person}
						sources={SAMPLE_SOURCES}
						lists={SAMPLE_PERSON_LISTS}
					/>
					<PersonSections
						owner={owner}
						person={person}
						interviews={SAMPLE_INTERVIEWS}
						touches={touches}
						sources={SAMPLE_SOURCES}
						lists={SAMPLE_PERSON_LISTS}
						career={<p>示例云科技 · 资深推荐算法工程师</p>}
					/>
				</div>
			</div>
		</Stage>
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
				facts={[
					"跨池共享联系流水",
					"简历原件与联系方式",
					"三处档案共享操作与名片",
				]}
				rules={{
					notes: [
						"档案默认显示履历。抽屉和搜索右栏的顶栏打开联系表单，独立页在右栏展开表单。",
						"求职状态和人才池使用填充 Tag。原件、联系记录和寻访清单各有独立分区。",
						"联系记录字段自带纵向布局与跟进日期就地校验红框，不套空壳 Form。",
					],
					usage: `<PersonActions person={person} sources={sources} linkToProfile />\n<PersonSummary person={person} sources={sources} lists={lists} />\n<PersonSections person={person} sources={sources} touches={touches} lists={lists} career={career} />`,
				}}
				sections={[
					{
						children: <DetailPlayground />,
						id: "detail-blocks",
						title: "人员档案",
					},
					{
						children: (
							<div className="mx-auto flex w-full max-w-xl flex-col gap-3">
								<Block padding={12} variant="outlined">
									<PersonOwner
										owner={{
											id: null,
											name: "",
											assignedAt: null,
											activeProtection: false,
											canClaim: true,
											canTransfer: true,
											canRelease: false,
										}}
										personId="ext-sample-01"
										viewerId="sample-admin"
									/>
								</Block>
								<Block padding={12} variant="outlined">
									<PersonOwner
										owner={{
											id: "sample-admin",
											name: "演示管理员",
											assignedAt: "2026-12-01T00:00:00Z",
											activeProtection: true,
											canClaim: false,
											canTransfer: true,
											canRelease: true,
										}}
										personId="ext-sample-01"
										viewerId="sample-admin"
									/>
								</Block>
								<Block padding={12} variant="outlined">
									<PersonOwner
										owner={{
											id: "colleague-1",
											name: "陈思琪（招聘HRBP）",
											assignedAt: "2026-12-01T00:00:00Z",
											activeProtection: true,
											canClaim: true,
											canTransfer: true,
											canRelease: true,
										}}
										personId="ext-sample-01"
										viewerId="sample-admin"
									/>
								</Block>
							</div>
						),
						id: "person-owner",
						title: "跟进归属与防撞单",
					},
					{
						children: (
							<div className="mx-auto w-full max-w-2xl">
								<PersonInterviews items={SAMPLE_INTERVIEWS} />
							</div>
						),
						id: "interview-evaluations",
						title: "历史面试评价",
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
