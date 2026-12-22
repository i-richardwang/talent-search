import "./dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import type { Root } from "react-dom/client";
import type {
	CommitOutcome,
	CopilotProposal,
	OperationPlan,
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
	digest: "提议时的指纹",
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

const HELD = "顾问乙 正处于近期跟进保护期，确认已和对方沟通后再接管";
const RECEIPTS = [
	["applied", "已登记联系"],
	["skipped", "跟进人没有变化"],
	["failed", "清单已归档，请先恢复"],
] as const;

/** 假服务端：held 是还在保护期里的人；指纹由操作和逐项结果拼成，情况一变就跟着变。 */
function harness(proposal: CopilotProposal = PROPOSAL) {
	const held = new Set(["X1"]);
	const previewed: WorkspaceOp[][] = [];
	const committed: { operations: WorkspaceOp[]; digest: string }[] = [];
	const state = { failing: false, refreshed: 0, touched: "未触达" };
	const planOf = (operations: WorkspaceOp[]): OperationPlan => {
		const items = operations.map((op, index) => {
			const personId = "personId" in op ? op.personId : "";
			if (op.kind !== "record_touch")
				return preview(op.kind, "ready", "「平台储备」 · 同名合成", { index });
			if (held.has(personId))
				return preview(op.kind, "needs_confirm", "外部甲", {
					index,
					warning: HELD,
				});
			return preview(
				op.kind,
				"ready",
				personId === "X1" ? "外部甲" : "外部丁",
				{
					index,
					diff: [
						{ field: "求职意向", before: state.touched, after: "开放可聊" },
					],
				},
			);
		});
		return { items, digest: JSON.stringify([operations, items]) };
	};
	const actions = {
		preview: async (operations: WorkspaceOp[]) => {
			previewed.push(operations);
			if (state.failing) throw new Error("断网");
			return planOf(operations);
		},
		commit: async (
			operations: WorkspaceOp[],
			digest: string,
		): Promise<CommitOutcome> => {
			committed.push({ digest, operations });
			const plan = planOf(operations);
			if (plan.digest !== digest) return { status: "drifted", plan };
			return {
				status: "committed",
				result: {
					applied: 1,
					skipped: 1,
					failed: 1,
					receipts: operations.map((op, index) => {
						const [status, message] = RECEIPTS[index] ?? RECEIPTS[0];
						return { index, kind: op.kind, status, message };
					}),
				},
			};
		},
		refresh: () => {
			state.refreshed++;
		},
	};
	act(() =>
		root.render(<CopilotProposalCard actions={actions} proposal={proposal} />),
	);
	return { actions, committed, held, planOf, previewed, state };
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

const buttonOf = (match: (text: string) => boolean) => {
	const found = [...host.querySelectorAll("button")].find((b) =>
		match(b.textContent ?? ""),
	);
	assert.ok(found);
	return found;
};
const click = async (element: Element | undefined) => {
	assert.ok(element);
	await act(async () => (element as HTMLElement).click());
	await settle();
};
const confirmBoxOf = (li: Element) =>
	[...li.querySelectorAll('[role="checkbox"]')].at(-1);
const [ready, takeover] = PROPOSAL.operations;
assert.ok(ready && takeover);
const joined: WorkspaceOp = {
	kind: "list_upsert_member",
	listId: LIST,
	stage: "跟进中",
	personId: "X2",
};

test("勾选确认只是卡片上的选择，不改操作；每次改选都对会执行的整批取指纹，执行时原样带回", async () => {
	const h = harness();
	await click(confirmBoxOf(itemOf("外部甲")));
	assert.deepEqual(h.previewed, [[ready, takeover]]);
	assert.equal(boxOf(itemOf("外部甲")).getAttribute("aria-checked"), "true");
	assert.equal(commitButton()?.textContent, "确认执行（2 项）");

	await click(buttonOf((text) => text.includes("后端工程师")));
	assert.deepEqual(h.previewed[1], [ready, takeover, joined]);
	assert.doesNotMatch(host.textContent ?? "", /有两位同名合成|未选定人员/);
	assert.equal(commitButton()?.textContent, "确认执行（3 项）");

	await click(commitButton());
	const operations = [ready, takeover, joined];
	assert.deepEqual(h.committed, [
		{ digest: h.planOf(operations).digest, operations },
	]);
	assert.equal(h.previewed.length, 2, "指纹是现成的，执行前不再取");
	assert.equal(h.state.refreshed, 1);
	assert.equal(commitButton(), undefined);
	assert.match(itemOf("外部丁").textContent ?? "", /已生效/);
	assert.match(itemOf("外部甲").textContent ?? "", /已跳过.*跟进人没有变化/);
	assert.match(itemOf("同名合成").textContent ?? "", /清单已归档，请先恢复/);
	assert.doesNotMatch(itemOf("在职合成").textContent ?? "", /已生效|已跳过/);
});

test("数据变了就换成最新情况、什么都不执行，提示核对后再点一次；接管的说明变了要重新勾选", async () => {
	const h = harness();
	await click(confirmBoxOf(itemOf("外部甲")));
	h.state.touched = "暂不联系";
	h.held.delete("X1");
	await click(commitButton());
	assert.equal(h.committed.length, 1);
	assert.match(host.textContent ?? "", /数据刚有变化，已更新为最新情况/);
	assert.match(itemOf("外部丁").textContent ?? "", /暂不联系 → 开放可聊/);
	assert.equal(
		itemOf("外部甲").querySelectorAll('[role="checkbox"]').length,
		1,
	);
	assert.equal(commitButton()?.textContent, "确认执行（2 项）");

	h.held.add("X1");
	await click(commitButton());
	assert.equal(h.committed.length, 2);
	assert.equal(
		boxOf(itemOf("外部甲")).getAttribute("aria-checked"),
		"false",
		"又进了保护期，之前没有就这句话确认过",
	);
	assert.equal(commitButton()?.textContent, "确认执行（1 项）");

	await click(commitButton());
	assert.deepEqual(h.committed[2]?.operations, [ready]);
	assert.match(itemOf("外部丁").textContent ?? "", /已生效/);
});

test("整批提议原样执行时直接用提议时的指纹；不全执行的先补取，和看到的一致才提交", async () => {
	const operations = [ready];
	const h = harness();
	const plan = h.planOf(operations);
	h.state.touched = "暂不联系";
	await click(commitButton());
	assert.deepEqual(h.previewed, [operations]);
	assert.equal(h.committed.length, 0, "看到的已经过时，先更新给用户看");
	assert.match(host.textContent ?? "", /数据刚有变化/);
	await click(commitButton());
	assert.equal(h.committed.length, 1);

	act(() => root.unmount());
	root = createRoot(host);
	const whole = harness({
		operations,
		previews: plan.items,
		digest: plan.digest,
		ambiguous: [],
	});
	await click(commitButton());
	assert.deepEqual(whole.previewed, []);
	assert.deepEqual(whole.committed, [{ digest: plan.digest, operations }]);
	assert.match(itemOf("外部丁").textContent ?? "", /已生效/);
});

test("取不到预检时：挑人和修改在原处报错，改选先记下、执行时再取", async () => {
	const h = harness();
	h.state.failing = true;
	await click(buttonOf((text) => text.includes("后端工程师")));
	assert.match(host.textContent ?? "", /没能更新这一项/);
	assert.match(host.textContent ?? "", /有两位同名合成/);

	await click(buttonOf((text) => text === "修改"));
	await click(buttonOf((text) => text === "保存"));
	assert.match(itemOf("外部丁").textContent ?? "", /没能更新这一项/);

	await click(confirmBoxOf(itemOf("外部甲")));
	assert.equal(commitButton()?.textContent, "确认执行（2 项）");
	h.state.failing = false;
	await click(commitButton());
	assert.deepEqual(h.committed[0]?.operations, [ready, takeover]);
});

test("修改联系记录就地编辑，保存后对整批重新预检", async () => {
	const h = harness();
	await click(buttonOf((text) => text === "修改"));
	await click(buttonOf((text) => text === "保存"));
	assert.deepEqual(
		h.previewed.map((ops) => ops.map((op) => op.kind)),
		[["record_touch"]],
	);
	assert.equal(commitButton()?.textContent, "确认执行（1 项）");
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
