import { useLoaderData, useRouterState } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useState } from "react";
import { abilitiesOf } from "#/kernel/auth";
import { ALL_MODULES } from "#/kernel/modules";
import { AppShell } from "#/routes/-components/app-shell";
import { HomeScreen } from "#/routes/-components/home-screen";
import { Segmented } from "../../kit/segmented";
import { type RootData, Routed } from "../../routed";

export function Shell({ children }: { children: ReactNode }) {
	return (
		<div className="text-fg">
			<AppShell>{children}</AppShell>
		</div>
	);
}

export function LayoutSwitch<Value extends string>({
	label,
	onChange,
	options,
	value,
}: {
	label: string;
	onChange: (next: Value) => void;
	options: { label: string; value: Value }[];
	value: Value;
}) {
	return (
		<div className="pointer-events-none fixed inset-x-0 bottom-4 z-stick flex justify-center">
			<div className="pointer-events-auto">
				<Segmented<Value>
					aria-label={label}
					onChange={onChange}
					options={options}
					value={value}
				/>
			</div>
		</div>
	);
}

type HomeState = "recent" | "empty" | "failed" | "keyword-only" | "user";

const STATES: { label: string; value: HomeState }[] = [
	{ label: "有搜索记录", value: "recent" },
	{ label: "普通用户", value: "user" },
	{ label: "还没有记录", value: "empty" },
	{ label: "记录取不到", value: "failed" },
	{ label: "未配置 AI 服务", value: "keyword-only" },
];

const ROOT: Record<HomeState, Partial<RootData>> = {
	user: {
		user: {
			id: "sample-user",
			name: "演示用户",
			username: "hr_user",
			admin: false,
			abilities: abilitiesOf({ role: "user", poolAccess: "none" }, ALL_MODULES),
			touchAssist: false,
			copilot: false,
			orgs: ["示例科技>出行事业部"],
		},
	},
	empty: { recent: { next: null, rows: [], total: 0 } },
	failed: { recent: null },
	"keyword-only": { understanding: false },
	recent: {},
};

function Home({ working }: { working: boolean }) {
	const asked = useRouterState({
		select: (state) => (state.location.search as { mode?: "keyword" }).mode,
	});
	const { understanding } = useLoaderData({ from: "__root__" });
	return (
		<HomeScreen
			asked={asked}
			lists={
				working
					? [
							{
								id: "sample-list",
								name: "平台技术负责人",
								visibility: "private",
							},
						]
					: []
			}
			todos={working ? { follow: 2, imports: 1 } : null}
			error={null}
			onQuery={() => true}
			understanding={understanding}
		/>
	);
}

export function HomePage() {
	const [state, setState] = useState<HomeState>("recent");
	return (
		<>
			<Routed key={state} root={ROOT[state]} url="/">
				<Shell>
					<Home working={state === "recent"} />
				</Shell>
			</Routed>
			<LayoutSwitch<HomeState>
				label="首页的状态"
				onChange={setState}
				options={STATES}
				value={state}
			/>
		</>
	);
}
