import { useState } from "react";
import { PersonInterviews } from "#/components/person-interviews";
import { OwnerMenu } from "#/components/person-owner";
import { PersonTouches } from "#/components/person-touches";
import { TouchFields } from "#/components/touch-fields";
import { Block } from "#/components/ui/block";
import { type Touch, touchSchema } from "#/ingestion/touch";
import { DocPage } from "../../kit/page";
import { Example, ExampleGrid } from "../../kit/stage";
import { Routed } from "../../routed";
import { useSampleTouches } from "../../samples/contacts";
import { SAMPLE_INTERVIEWS, SAMPLE_TODAY } from "../../samples/person";

/** 林示例的联系记录：自己写的那条可以改。 */
function Touches() {
	const touches = useSampleTouches();
	return (
		<div className="mx-auto w-full max-w-2xl">
			<PersonTouches canRecord items={touches} today={SAMPLE_TODAY} />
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
				facts={[
					"跨池共享联系流水",
					"登记联系只在页头一处",
					"面试评价按缺失展示",
				]}
				rules={{
					notes: [
						"登记联系从详情页头的图标按钮打开对话框；联系记录页签只列记录，自己写的那条就地改。",
						"联系记录字段自带纵向布局与跟进日期就地校验红框，不套空壳 Form。",
						"面试记录的结果、风险都是中性的字，缺失的评价写缺失。",
					],
					usage: `<PersonTouches items={touches} today={today} canRecord={canRecord} />\n<PersonInterviews items={interviews} />\n<TouchFields value={touch} onChange={setTouch} error={error} />`,
				}}
				sections={[
					{
						children: <Touches />,
						id: "touches",
						title: "联系记录",
					},
					{
						children: (
							<div className="mx-auto flex w-full max-w-xl flex-col gap-3">
								<Block padding={12} variant="outlined">
									<OwnerMenu
										owner={{
											id: null,
											name: "",
											activeProtection: false,
											claim: "direct",
											canTransfer: true,
											canRelease: false,
										}}
										personId="ext-sample-01"
									/>
								</Block>
								<Block padding={12} variant="outlined">
									<OwnerMenu
										owner={{
											id: "sample-admin",
											name: "演示管理员",
											activeProtection: true,
											claim: null,
											canTransfer: true,
											canRelease: true,
										}}
										personId="ext-sample-01"
									/>
								</Block>
								<Block padding={12} variant="outlined">
									<OwnerMenu
										owner={{
											id: "colleague-1",
											name: "陈思琪（招聘HRBP）",
											activeProtection: true,
											claim: "direct",
											canTransfer: true,
											canRelease: true,
										}}
										personId="ext-sample-01"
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
