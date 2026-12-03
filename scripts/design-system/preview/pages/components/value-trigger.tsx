import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";
import { DatePicker } from "#/components/ui/date-picker";
import {
	DropdownMenuPopup,
	DropdownMenuPortal,
	DropdownMenuPositioner,
	DropdownMenuRoot,
	DropdownMenuTrigger,
	renderDropdownMenuItems,
} from "#/components/ui/dropdown-menu";
import { Icon } from "#/components/ui/icon";
import { Text } from "#/components/ui/text";
import { ValueTrigger } from "#/components/ui/value-trigger";
import { DocPage } from "../../kit/page";
import { Example, ExampleGrid, Stage } from "../../kit/stage";

const INTENTS = ["开放可聊", "积极看机会", "流程中", "暂不看机会"];

function IntentMenu() {
	const [intent, setIntent] = useState("开放可聊");
	return (
		<DropdownMenuRoot>
			<DropdownMenuTrigger>
				<ValueTrigger aria-label={`求职意向：${intent}，点开可改`}>
					{intent}
					<Icon icon={ChevronDownIcon} size="small" />
				</ValueTrigger>
			</DropdownMenuTrigger>
			<DropdownMenuPortal>
				<DropdownMenuPositioner>
					<DropdownMenuPopup>
						{renderDropdownMenuItems([
							{
								onValueChange: setIntent,
								options: INTENTS.map((value) => ({ label: value, value })),
								type: "radio",
								value: intent,
							},
						])}
					</DropdownMenuPopup>
				</DropdownMenuPositioner>
			</DropdownMenuPortal>
		</DropdownMenuRoot>
	);
}

function Playground() {
	return (
		<Stage
			footer={
				<>
					<span>平时就是取值本身，悬停和打开时铺一层底</span>
					<span>左右内边距被负外边距抵掉，字和旁边不能点的一格对齐</span>
				</>
			}
		>
			<div className="grid w-full max-w-sm grid-cols-[auto_1fr] items-center gap-x-6 gap-y-2">
				<Text type="secondary">只读的一格</Text>
				<Text>开放可聊</Text>
				<Text type="secondary">能改的一格</Text>
				<div>
					<IntentMenu />
				</div>
			</div>
		</Stage>
	);
}

function Usage() {
	const [follow, setFollow] = useState<string | null>("2026-12-05");
	return (
		<ExampleGrid>
			<Example
				description="放进 DropdownMenuTrigger，点开是几选一的菜单。"
				title="下拉菜单的触发器"
			>
				<IntentMenu />
			</Example>
			<Example
				description='DatePicker 的 variant="text" 把触发器画成它。'
				title="日期"
			>
				<DatePicker
					format={(day) =>
						`${Number(day.slice(5, 7))}月${Number(day.slice(8))}日`
					}
					min="2026-12-03"
					onChange={setFollow}
					value={follow}
					variant="text"
				/>
			</Example>
		</ExampleGrid>
	);
}

export function ValueTriggerPage() {
	return (
		<DocPage
			facts={["高 24，和小号按钮一样", "悬停与打开时铺一层底"]}
			rules={{
				notes: [
					"名单一格里点一下就能改的取值（意向、阶段、跟进人、日期）用 ValueTrigger，不另画按钮。",
					"平时只画取值本身；铺底比名单行的悬停底深一档，在悬停的行上也看得出来。",
					"名单一行的高度不因为这一格能点而变。",
					"没有权限改时直接写取值，不放 ValueTrigger。",
				],
				usage: `<DropdownMenuTrigger>\n  <ValueTrigger aria-label="求职意向：开放可聊，点开可改">\n    开放可聊\n  </ValueTrigger>\n</DropdownMenuTrigger>`,
			}}
			sections={[
				{
					children: <Playground />,
					id: "playground",
					title: "取值本身就是触发器",
				},
				{ children: <Usage />, id: "usage", title: "使用场景" },
			]}
		/>
	);
}
