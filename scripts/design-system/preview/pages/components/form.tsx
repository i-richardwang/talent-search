import { useState } from "react";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import { Form } from "#/components/ui/form";
import { Input } from "#/components/ui/input";
import { DocPage } from "../../kit/page";
import { Example, ExampleGrid, Stage } from "../../kit/stage";

const wait = () => new Promise<void>((done) => setTimeout(done, 900));

function ListFields() {
	return (
		<>
			<Form.Field label="名称" name="name">
				<Input
					defaultValue="平台负责人储备"
					placeholder="例如：平台负责人储备"
				/>
			</Form.Field>
			<Form.Field
				desc="勾上之后，所在部门的同事也能看到并一起推进。"
				label="组织共享"
				name="shared"
			>
				<Checkbox />
			</Form.Field>
		</>
	);
}

function Playground() {
	const [busy, setBusy] = useState(false);
	const [submitted, setSubmitted] = useState<string | null>(null);
	return (
		<div className="flex flex-col gap-4">
			<Stage
				className="items-stretch"
				footer={
					<>
						<span>窄屏标签在上、宽屏标签在左</span>
						<span>{submitted ?? "还没有提交"}</span>
					</>
				}
			>
				<Form
					onFormSubmit={async (values) => {
						setBusy(true);
						await wait();
						setBusy(false);
						setSubmitted(`已建好：${String(values.name ?? "")}`);
					}}
				>
					<ListFields />
					<div className="flex justify-end">
						<Button htmlType="submit" loading={busy} type="primary">
							新建清单
						</Button>
					</div>
				</Form>
			</Stage>
		</div>
	);
}

function Usage() {
	const [shared, setShared] = useState(false);
	return (
		<ExampleGrid>
			<Example
				description="登录等连续填写场景，标签固定在输入框上方。"
				title="纵向填写"
			>
				<Form layout="vertical">
					<Form.Field label="用户名" name="username">
						<Input placeholder="输入用户名" autoComplete="username" />
					</Form.Field>
					<Form.Field label="密码" name="password">
						<Input
							placeholder="输入密码"
							type="password"
							autoComplete="current-password"
						/>
					</Form.Field>
				</Form>
			</Example>
			<Example
				description="只有一个开关项时，用一个字段写清勾上之后会发生什么。"
				title="单项设置"
			>
				<Form className="w-full">
					<Form.Field
						desc="勾上之后，所在部门的同事也能看到并一起推进。"
						label="组织共享"
					>
						<Checkbox checked={shared} onChange={setShared} />
					</Form.Field>
				</Form>
			</Example>
		</ExampleGrid>
	);
}

export function FormPage() {
	return (
		<DocPage
			facts={["按宽度排", "字段用 Form.Field"]}
			rules={{
				notes: [
					"字段用 Form.Field 包住控件，标签和说明写在 label、desc 上，不手写标签行。",
					"输入用 Input，图标与提交放进它的插槽或表单底部。",
					'提交用 onFormSubmit 拿到按 name 收集的字段值，提交按钮是 htmlType="submit" 的 Button。',
					'默认窄屏标签在上、宽屏标签在左；连续填写的表单用 layout="vertical"。',
				],
				usage: `<Form>\n  <Form.Field desc="勾上之后，所在部门的同事也能看到并一起推进。" label="组织共享">\n    <Checkbox checked={shared} onChange={setShared} />\n  </Form.Field>\n</Form>`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "试用表单" },
				{ children: <Usage />, id: "usage", title: "使用场景" },
			]}
		/>
	);
}
