import "./dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import type { Root } from "react-dom/client";
import type {
	CommitResult,
	CopilotProposal,
	OperationPreviewItem,
	WorkspaceOp,
} from "#/kernel/workspace-ops";

const { act, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const {
	usePublishSelection,
	usePublishWorkspaceContext,
	useWorkspaceContext,
	WorkspaceContextProvider,
} = await import("#/components/workspace-context");
const { CopilotProposalCard } = await import(
	"#/routes/-components/copilot-proposal-card"
);

const LIST = "00000000-0000-4000-8000-000000000001";
const touch = {
	touched: "2026-12-15",
	intent: "开放可聊" as const,
	nextFollowUp: null,
	notes: "",
};

const preview = (
	kind: WorkspaceOp["kind"],
	status: OperationPreviewItem["status"],
	target: string,
	extra: Partial<OperationPreviewItem> = {},
): OperationPreviewItem => ({
	index: 0,
	kind,
	status,
	target,
	diff: [],
	...extra,
});

const PROPOSAL: CopilotProposal = {
	operations: [
		{ kind: "record_touch", personId: "X4", touch },
		{ kind: "record_touch", personId: "X1", touch, takeover: "direct" },
		{ kind: "record_touch", personId: "EMP", touch },
	],
	previews: [
		preview("record_touch", "ready", "外部丁", {
			diff: [{ field: "求职意向", before: "未触达", after: "开放可聊" }],
		}),
		preview("record_touch", "needs_confirm", "外部甲", {
			warning: "顾问乙 正处于近期跟进保护期，确认已和对方沟通后再接管",
		}),
		preview("record_touch", "blocked", "在职合成", {
			reason: "在职员工不登记联系",
		}),
	],
	ambiguous: [
		{
			reason: "有两位同名合成",
			candidates: [
				{ personId: "X2", name: "同名合成", role: "后端工程师" },
				{ personId: "X3", name: "同名合成", role: "测试工程师" },
			],
			draft: { kind: "list_upsert_member", listId: LIST, stage: "跟进中" },
		},
	],
};

let host: HTMLElement;
let root: Root;

beforeEach(() => {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
});

function harness() {
	const previewed: WorkspaceOp[][] = [];
	const committed: WorkspaceOp[][] = [];
	const notified: { operations: WorkspaceOp[]; result: CommitResult }[] = [];
	let refreshed = 0;
	const actions = {
		preview: async (operations: WorkspaceOp[]) => {
			previewed.push(operations);
			const [op] = operations;
			if (op?.kind === "record_touch")
				return [preview("record_touch", "ready", "外部甲")];
			return [
				preview("list_upsert_member", "ready", "「平台储备」 · 同名合成"),
			];
		},
		commit: async (operations: WorkspaceOp[]): Promise<CommitResult> => {
			committed.push(operations);
			return {
				applied: 1,
				skipped: 1,
				failed: 1,
				receipts: [
					{
						index: 0,
						kind: "record_touch",
						status: "applied",
						message: "已登记联系",
					},
					{
						index: 1,
						kind: "record_touch",
						status: "skipped",
						message: "跟进人没有变化",
					},
					{
						index: 2,
						kind: "list_upsert_member",
						status: "failed",
						message: "清单已归档，请先恢复",
					},
				],
			};
		},
		refresh: () => {
			refreshed++;
		},
	};
	act(() =>
		root.render(
			<CopilotProposalCard
				actions={actions}
				onCommitted={(operations, result) =>
					notified.push({ operations, result })
				}
				proposal={PROPOSAL}
			/>,
		),
	);
	return {
		actions,
		previewed,
		committed,
		notified,
		refreshed: () => refreshed,
	};
}

const items = () => [...host.querySelectorAll("li")];
const itemOf = (target: string) => {
	const found = items().find((li) => li.textContent?.includes(target));
	assert.ok(found, target);
	return found;
};
const boxOf = (li: Element) => {
	const box = li.querySelector('[role="checkbox"]');
	assert.ok(box);
	return box;
};
const commitButton = () =>
	[...host.querySelectorAll("button")].find((b) =>
		b.textContent?.startsWith("确认执行"),
	);
const settle = () => act(async () => {});

test("四种状态：可执行默认勾选、需确认不勾选并给出接管开关、不能执行置灰并写明原因、重名列出候选人", () => {
	harness();
	assert.equal(boxOf(itemOf("外部丁")).getAttribute("aria-checked"), "true");
	assert.match(itemOf("外部丁").textContent ?? "", /求职意向未触达 → 开放可聊/);
	const held = itemOf("外部甲");
	assert.equal(boxOf(held).getAttribute("aria-checked"), "false");
	assert.ok(boxOf(held).hasAttribute("data-disabled"));
	assert.match(held.textContent ?? "", /保护期/);
	assert.match(held.textContent ?? "", /确认已沟通并接管/);
	const blocked = itemOf("在职合成");
	assert.ok(boxOf(blocked).hasAttribute("data-disabled"));
	assert.equal(
		blocked.querySelector(".text-error")?.textContent,
		"在职员工不登记联系",
	);
	assert.match(host.textContent ?? "", /有两位同名合成/);
	assert.match(host.textContent ?? "", /同名合成（测试工程师）/);
	assert.match(host.textContent ?? "", /另有 1 项未选定人员，本次不执行/);
	assert.equal(commitButton()?.textContent, "确认执行（1 项）");
});

test("确认接管后重新预检并勾选；挑选重名候选人后补成一项操作；执行后逐项给出回执并刷新页面", async () => {
	const h = harness();
	const confirm = [
		...itemOf("外部甲").querySelectorAll('[role="checkbox"]'),
	].at(-1);
	assert.ok(confirm);
	await act(async () => (confirm as HTMLElement).click());
	await settle();
	assert.deepEqual(h.previewed[0], [
		{ kind: "record_touch", personId: "X1", touch, takeover: "confirm" },
	]);
	assert.equal(boxOf(itemOf("外部甲")).getAttribute("aria-checked"), "true");
	assert.equal(commitButton()?.textContent, "确认执行（2 项）");

	const pick = [...host.querySelectorAll("button")].find((b) =>
		b.textContent?.includes("后端工程师"),
	);
	assert.ok(pick);
	await act(async () => pick.click());
	await settle();
	assert.deepEqual(h.previewed[1], [
		{
			kind: "list_upsert_member",
			listId: LIST,
			stage: "跟进中",
			personId: "X2",
		},
	]);
	assert.doesNotMatch(host.textContent ?? "", /有两位同名合成/);
	assert.doesNotMatch(host.textContent ?? "", /未选定人员/);
	assert.equal(commitButton()?.textContent, "确认执行（3 项）");

	await act(async () => commitButton()?.click());
	await settle();
	assert.deepEqual(
		h.committed[0]?.map((op) => op.kind),
		["record_touch", "record_touch", "list_upsert_member"],
	);
	assert.equal(h.notified.length, 1);
	assert.equal(h.notified[0]?.result.applied, 1);
	assert.equal(h.refreshed(), 1);
	assert.equal(commitButton(), undefined);
	assert.match(itemOf("外部丁").textContent ?? "", /已生效/);
	assert.match(itemOf("外部甲").textContent ?? "", /已跳过.*跟进人没有变化/);
	assert.match(itemOf("同名合成").textContent ?? "", /清单已归档，请先恢复/);
	assert.doesNotMatch(itemOf("在职合成").textContent ?? "", /已生效|已跳过/);
});

test("重名挑人失败在对应待选项内报错，且修改联系记录也支持就地编辑", async () => {
	const previewed: WorkspaceOp[][] = [];
	act(() =>
		root.render(
			<CopilotProposalCard
				actions={{
					preview: async (ops) => {
						previewed.push(ops);
						if (ops[0]?.kind === "list_upsert_member") throw new Error("boom");
						return [preview("revise_touch", "ready", "外部丁的联系记录")];
					},
					commit: async () => ({
						applied: 0,
						skipped: 0,
						failed: 0,
						receipts: [],
					}),
					refresh: () => {},
				}}
				proposal={{
					operations: [{ kind: "revise_touch", touchId: 7, touch }],
					previews: [preview("revise_touch", "ready", "外部丁的联系记录")],
					ambiguous: PROPOSAL.ambiguous,
				}}
			/>,
		),
	);
	const pick = [...host.querySelectorAll("button")].find((b) =>
		b.textContent?.includes("后端工程师"),
	);
	assert.ok(pick);
	await act(async () => pick.click());
	await settle();
	assert.match(host.textContent ?? "", /没能更新这一项/);

	const edit = [...host.querySelectorAll("button")].find(
		(b) => b.textContent === "修改",
	);
	assert.ok(edit);
	await act(async () => edit.click());
	const save = [...host.querySelectorAll("button")].find(
		(b) => b.textContent === "保存",
	);
	assert.ok(save);
	await act(async () => save.click());
	await settle();
	assert.equal(previewed.at(-1)?.[0]?.kind, "revise_touch");
});

test("工作台页面上下文：三层互不覆盖、切换抽屉不触发无限重渲染，卸载自动撤回", () => {
	let renders = 0;
	const latest: { current: ReturnType<typeof useWorkspaceContext> } = {
		current: null,
	};
	function Page({
		showOverlay,
		picked,
	}: {
		showOverlay: boolean;
		picked: { personId: string; name: string }[];
	}) {
		renders++;
		usePublishWorkspaceContext({
			page: "list",
			listId: LIST,
			listName: "平台储备",
		});
		usePublishSelection(picked);
		return showOverlay ? <Overlay /> : null;
	}
	function Overlay() {
		usePublishWorkspaceContext(
			{ personId: "X1", personName: "外部甲" },
			"overlay",
		);
		return null;
	}
	function Reader() {
		latest.current = useWorkspaceContext();
		return null;
	}
	function Harness() {
		const [showOverlay, setShowOverlay] = useState(true);
		const [picked, setPicked] = useState([{ personId: "X2", name: "外部乙" }]);
		return (
			<WorkspaceContextProvider>
				<Page picked={picked} showOverlay={showOverlay} />
				<Reader />
				<button onClick={() => setShowOverlay(false)} type="button">
					关浮层
				</button>
				<button onClick={() => setPicked([])} type="button">
					清空选人
				</button>
			</WorkspaceContextProvider>
		);
	}
	act(() => root.render(<Harness />));
	assert.ok(renders < 10, `渲染次数异常：${renders}`);
	assert.deepEqual(latest.current?.context, {
		page: "list",
		listId: LIST,
		listName: "平台储备",
		selectedPeople: [{ personId: "X2", name: "外部乙" }],
		personId: "X1",
		personName: "外部甲",
	});
	act(() => latest.current?.setCopilotOpen(true));
	assert.ok(renders < 15, `切换抽屉不应引发反复重渲染：${renders}`);

	const closeOverlay = [...host.querySelectorAll("button")].find(
		(b) => b.textContent === "关浮层",
	);
	act(() => closeOverlay?.click());
	assert.equal(latest.current?.context.personId, undefined);
	assert.equal(latest.current?.context.listName, "平台储备");
	assert.equal(latest.current?.context.selectedPeople?.length, 1);

	const clearPicked = [...host.querySelectorAll("button")].find(
		(b) => b.textContent === "清空选人",
	);
	act(() => clearPicked?.click());
	assert.equal(latest.current?.context.selectedPeople, undefined);
	assert.equal(latest.current?.context.listName, "平台储备");
});

test("重开已确认的提议只展示实际回执，不再提供执行按钮", () => {
	const { actions } = harness();
	act(() =>
		root.render(
			<CopilotProposalCard
				actions={actions}
				proposal={{
					...PROPOSAL,
					committed: { applied: 1, failed: 0, skipped: 0 },
					committedOps: PROPOSAL.operations.slice(0, 1),
					receipts: [
						{
							index: 0,
							kind: "record_touch",
							status: "applied",
							message: "已保存联系记录",
						},
					],
				}}
			/>,
		),
	);
	assert.match(host.textContent ?? "", /已执行 1 项.*已保存联系记录/);
	assert.doesNotMatch(host.textContent ?? "", /确认执行/);
});
