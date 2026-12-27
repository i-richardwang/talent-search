import "./dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import type { Root } from "react-dom/client";
import type {
	CommitOutcome,
	CopilotBatch,
	CopilotDraftChange,
	CopilotProposal,
	CopilotStoredProposal,
	OperationPlan,
	OperationPreviewItem,
	WorkspaceOp,
} from "#/kernel/workspace-ops";

import type { ProposalActions } from "#/routes/-components/copilot-proposal-card";

const { bindPerson } = await import("#/kernel/workspace-ops");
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
function harness(
	proposal: CopilotStoredProposal = PROPOSAL,
	options: {
		sourceText?: (id: number) => string | undefined;
		lookup?: ProposalActions["lookup"];
	} = {},
) {
	const held = new Set(["X1"]);
	const previewed: WorkspaceOp[][] = [];
	const committed: { operations: WorkspaceOp[]; digest: string }[] = [];
	const batches: CopilotBatch[] = [];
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
	const edits: CopilotDraftChange[] = [];
	const replies: (CopilotStoredProposal | null | Error)[] = [];
	const render = (msg: CopilotStoredProposal | null) =>
		root.render(
			msg && (
				<CopilotProposalCard
					actions={actions}
					proposal={msg}
					sourceText={options.sourceText}
				/>
			),
		);
	const actions: ProposalActions = {
		lookup: options.lookup,
		edit: async (change) => {
			edits.push(change);
			if (state.failing) throw new Error("没能更新这一项");
			const reply = replies.shift();
			if (reply instanceof Error) throw reply;
			assert.notEqual(reply, undefined, "测试缺少草稿保存回执");
			render(reply ?? null);
		},
		preview: async (operations: WorkspaceOp[]) => {
			previewed.push(operations);
			if (state.failing) throw new Error("断网");
			return planOf(operations);
		},
		commit: async (
			operations: WorkspaceOp[],
			digest: string,
			batch: CopilotBatch,
		): Promise<CommitOutcome> => {
			committed.push({ digest, operations });
			batches.push(batch);
			if (state.failing) throw new Error("断网");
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
	function picked(...people: string[]) {
		replies.push({
			...proposal,
			digest: null,
			ambiguous: proposal.ambiguous.map((item, i) => {
				const id = people[i];
				return id
					? {
							...item,
							selectedPersonId: id,
							preview: planOf([bindPerson(item.draft, id)]).items[0],
						}
					: item;
			}),
		});
	}
	act(() => render(proposal));
	return {
		actions,
		edits,
		replies,
		picked,
		batches,
		committed,
		held,
		planOf,
		previewed,
		state,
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
	harness({ ...PROPOSAL, privateOmitted: true });
	assert.match(host.textContent ?? "", /省略部分个人信息/);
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

	h.picked("X2");
	await click(buttonOf((text) => text.includes("后端工程师")));
	assert.deepEqual(h.edits, [{ key: "pick-0", personId: "X2" }]);
	assert.doesNotMatch(host.textContent ?? "", /有两位同名合成|未选定人员/);
	assert.equal(commitButton()?.textContent, "确认执行（3 项）");

	await click(commitButton());
	const operations = [ready, takeover, joined];
	assert.deepEqual(h.committed, [
		{ digest: h.planOf(operations).digest, operations },
	]);
	assert.equal(h.previewed.length, 2, "选人保存后，以最终勾选的三行一起预检");
	assert.equal(h.state.refreshed, 1);
	assert.equal(commitButton()?.textContent, "确认执行（0 项）");
	assert.deepEqual(h.batches[0]?.keys, ["op-0", "op-1", "pick-0"]);
	assert.match(itemOf("外部丁").textContent ?? "", /已生效/);
	assert.match(itemOf("外部甲").textContent ?? "", /已跳过.*跟进人没有变化/);
	assert.match(itemOf("同名合成").textContent ?? "", /清单已归档，请先恢复/);
	assert.doesNotMatch(itemOf("在职合成").textContent ?? "", /已生效|已跳过/);
	await click(boxOf(itemOf("同名合成")));
	await click(commitButton());
	assert.deepEqual(h.committed[1]?.operations, [joined]);
	assert.deepEqual(h.batches[1]?.keys, ["pick-0"]);
	assert.match(itemOf("同名合成").textContent ?? "", /已生效/);
});

test("未选项留在原卡片，断线重试沿用批次，确认余项换新批次", async () => {
	const h = harness();
	h.picked("X2");
	await click(buttonOf((text) => text.includes("后端工程师")));
	await click(boxOf(itemOf("外部丁")));
	h.state.failing = true;
	await click(commitButton());
	assert.match(host.textContent ?? "", /断网/);
	h.state.failing = false;
	await click(commitButton());
	assert.deepEqual(h.batches[0], h.batches[1]);
	assert.deepEqual(h.batches[0]?.keys, ["pick-0"]);
	assert.match(host.textContent ?? "", /已处理 1 项 · 待处理 3 项/);
	assert.equal(boxOf(itemOf("外部丁")).getAttribute("aria-checked"), "false");
	assert.equal(boxOf(itemOf("同名合成")).hasAttribute("data-disabled"), true);
	await click(boxOf(itemOf("外部丁")));
	await click(commitButton());
	assert.notEqual(h.batches[2]?.id, h.batches[1]?.id);
	assert.deepEqual(h.batches[2]?.keys, ["op-0"]);
	assert.match(host.textContent ?? "", /已处理 2 项 · 待处理 2 项/);
});

test("同一处提及只挑一次，可在确认之前更换，同名的另一处仍然独立", async () => {
	const [item] = PROPOSAL.ambiguous;
	assert.ok(item);
	const h = harness({
		operations: [],
		previews: [],
		digest: null,
		ambiguous: [
			{ ...item, groupKey: "first" },
			{ ...item, groupKey: "first", draft: { kind: "record_touch", touch } },
			{ ...item, groupKey: "other" },
		],
	});
	const choices = () => host.querySelectorAll('[aria-label="请选择是哪一位"]');
	assert.equal(choices().length, 2);
	h.picked("X2", "X2");
	await click(buttonOf((text) => text.includes("后端工程师")));
	assert.deepEqual(h.edits, [{ key: "pick-0", personId: "X2" }]);
	assert.equal(commitButton()?.textContent, "确认执行（2 项）");
	assert.equal(choices().length, 1);
	await click(buttonOf((text) => text === "更换人选"));
	assert.equal(choices().length, 2);
	h.picked("X3", "X3");
	await click(buttonOf((text) => text.includes("测试工程师")));
	await click(commitButton());
	assert.deepEqual(h.batches[0]?.keys, ["pick-0", "pick-1"]);
	assert.deepEqual(h.committed[0]?.operations, [
		{ ...joined, personId: "X3" },
		{ kind: "record_touch", personId: "X3", touch },
	]);
	assert.equal(choices().length, 1);
	h.picked("X3", "X3", "X2");
	const finished = h.replies[0];
	assert.ok(finished && !(finished instanceof Error));
	finished.completed = h.committed[0]?.operations.map((op, index) => ({
		key: `pick-${index}`,
		op,
		receipt: { index, kind: op.kind, status: "applied", message: "已完成" },
	}));
	await click(buttonOf((text) => text.includes("后端工程师")));
	await click(commitButton());
	assert.deepEqual(h.committed[1]?.operations, [joined]);
	assert.deepEqual(h.batches[1]?.keys, ["pick-2"]);
});

test("重开部分完成卡片，同组剩余项已选定人，重新查看后单独提交", async () => {
	const [item] = PROPOSAL.ambiguous;
	assert.ok(item);
	const h = harness({
		operations: [],
		previews: [],
		digest: null,
		ambiguous: [
			{ ...item, groupKey: "first" },
			{ ...item, groupKey: "first", draft: { kind: "record_touch", touch } },
		],
		completed: [
			{
				key: "pick-0",
				op: joined,
				receipt: {
					index: 0,
					kind: "list_upsert_member",
					status: "applied",
					message: "已更新",
				},
			},
		],
	});
	assert.doesNotMatch(host.textContent ?? "", /更换人选|测试工程师/);
	assert.match(host.textContent ?? "", /已处理 1 项 · 待处理 1 项/);
	await click(boxOf(itemOf("沿用已确认的人选")));
	await click(commitButton());
	assert.deepEqual(h.batches[0]?.keys, ["pick-1"]);
	assert.deepEqual(h.committed[0]?.operations, [
		{ kind: "record_touch", personId: "X2", touch },
	]);
	assert.equal(commitButton(), undefined);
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
	await click(commitButton());
	assert.equal(h.committed.length, 0, "未保存的修改不允许提交旧内容");
	await click(buttonOf((text) => text === "取消"));

	await click(confirmBoxOf(itemOf("外部甲")));
	assert.equal(commitButton()?.textContent, "确认执行（2 项）");
	h.state.failing = false;
	await click(commitButton());
	assert.deepEqual(h.committed[0]?.operations, [ready, takeover]);
});

test("就地保存后以服务端返回的预览为准，原有勾选不变", async () => {
	const h = harness();
	await click(boxOf(itemOf("外部丁")));
	h.replies.push({
		...PROPOSAL,
		revision: 1,
		previews: [
			preview("record_touch", "ready", "合成新预览"),
			...PROPOSAL.previews.slice(1),
		],
	});
	await click(buttonOf((text) => text === "修改"));
	await click(buttonOf((text) => text === "保存"));
	assert.deepEqual(h.edits, [{ key: "op-0", op: ready }]);
	assert.equal(
		boxOf(itemOf("合成新预览")).getAttribute("aria-checked"),
		"false",
	);
	assert.equal(commitButton()?.textContent, "确认执行（0 项）");
});

test("就地修改跟进提议，保留没动过的内容，不给未填写的项补空值", async () => {
	const op: WorkspaceOp = {
		kind: "revise_touch",
		touchId: 71,
		touch: { nextFollowUp: "2026-12-30" },
	};
	const proposal = {
		operations: [op],
		ambiguous: [],
		digest: "提议时的指纹",
		previews: [preview(op.kind, "ready", "合成记录")],
	};
	const h = harness(proposal);
	h.replies.push({ ...proposal, revision: 1 });
	await click(buttonOf((text) => text === "修改"));
	assert.match(host.textContent ?? "", /追加备注/);
	assert.match(host.textContent ?? "", /保持原值/);
	await click(buttonOf((text) => text === "保存"));
	assert.deepEqual(h.edits, [{ key: "op-0", op }]);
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

test("号码前置或跨人换号都保留在同一条原话，手动点选才保存到指定草稿行", async () => {
	const text =
		"㍿ １３８００００００００ 合成甲，synthetic@example.test 合成乙。对了合成甲换号了，新号13800004444";
	const source = (name: string) => ({
		messageId: 9,
		start: text.indexOf(name),
		end: text.indexOf(name) + name.length,
	});
	const proposal = {
		...PROPOSAL,
		sources: { "op-0": source("合成甲"), "op-1": source("合成乙") },
	};
	const h = harness(proposal, {
		sourceText: (id) => (id === 9 ? text : undefined),
	});
	const first = itemOf("外部丁");
	const second = itemOf("外部甲");
	assert.equal(first.querySelector("blockquote")?.textContent, text);
	assert.equal(second.querySelector("blockquote")?.textContent, text);
	assert.equal(first.querySelector("mark")?.textContent, "合成甲");
	assert.equal(second.querySelector("mark")?.textContent, "合成乙");
	assert.equal(h.edits.length, 0);
	await click(first.querySelector("summary") ?? undefined);
	const revised = { ...ready, touch: { ...touch, notes: "13800004444" } };
	h.replies.push({
		...proposal,
		revision: 1,
		digest: null,
		operations: [revised, ...proposal.operations.slice(1)],
	});
	await click(
		first.querySelector('button[aria-label="13800004444 加入备注"]') ??
			undefined,
	);
	assert.equal(h.committed.length, 0);
	assert.deepEqual(h.edits, [{ key: "op-0", op: revised }]);
	assert.ok(
		first
			.querySelector('button[aria-label="13800004444 已加入"]')
			?.hasAttribute("disabled"),
	);
	await click(second.querySelector("summary") ?? undefined);
	assert.ok(second.querySelector('button[aria-label="13800004444 加入备注"]'));
	await click(commitButton());
	assert.deepEqual(h.committed[0]?.operations, [revised]);
});

async function findPerson(query: string) {
	const search = host.querySelector<HTMLInputElement>(
		'input[aria-label="查找其他人选"]',
	);
	assert.ok(search);
	await act(async () => {
		Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set?.call(search, query);
		search.dispatchEvent(new Event("input", { bubbles: true }));
	});
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 260));
	});
}

test("换人需服务端接受，不能携带旧号码，失败可以取消，成功后只执行新的人选", async () => {
	const proposal = {
		keys: ["r4"],
		operations: [ready],
		previews: [preview("record_touch", "ready", "外部丁")],
		ambiguous: [],
		digest: null,
	};
	const lookup = async () => ({
		people: [{ personId: "X9", name: "合成新联系人", role: "测试岗位" }],
		total: 1,
		hasMore: false,
	});
	const h = harness(proposal, { lookup });
	h.replies.push(new Error("请先移除备注中的联系方式"));
	await click(buttonOf((t) => t === "更换人选"));
	await findPerson("合成新联系人");
	await click(buttonOf((t) => t.includes("合成新联系人")));
	assert.match(host.textContent ?? "", /请先移除备注中的联系方式/);
	assert.ok(commitButton()?.disabled);
	await click(buttonOf((t) => t === "取消"));
	assert.ok(itemOf("外部丁"));
	await click(buttonOf((t) => t === "更换人选"));
	await findPerson("合成新联系人");
	const corrected: WorkspaceOp = {
		kind: "record_touch",
		personId: "X9",
		touch,
	};
	h.replies.push({
		...proposal,
		revision: 1,
		operations: [corrected],
		previews: h.planOf([corrected]).items,
		digest: h.planOf([corrected]).digest,
	});
	await click(buttonOf((t) => t.includes("合成新联系人")));
	assert.deepEqual(h.edits, [
		{ key: "r4", personId: "X9" },
		{ key: "r4", personId: "X9" },
	]);
	await click(commitButton());
	assert.deepEqual(h.committed[0]?.operations, [corrected]);
	assert.deepEqual(h.batches[0]?.keys, ["r4"]);
	assert.doesNotMatch(host.textContent ?? "", /移出草稿|更换人选/);
});

test("待选和已选行均可按稳定的行号移除，最后一行撤回后无提交入口", async () => {
	const proposal = {
		...PROPOSAL,
		keys: ["r1", "r5"],
		operations: [ready],
		previews: [preview("record_touch", "ready", "外部丁")],
		digest: null,
	};
	const h = harness(proposal);
	h.replies.push(
		{ ...proposal, keys: ["r5"], revision: 1, operations: [], previews: [] },
		null,
	);
	await click(buttonOf((t) => t === "移出草稿"));
	assert.equal(commitButton(), undefined);
	assert.doesNotMatch(host.textContent ?? "", /外部丁/);
	assert.match(host.textContent ?? "", /有两位同名/);
	await click(buttonOf((t) => t === "移出草稿"));
	assert.deepEqual(h.edits, [
		{ key: "r1", remove: true },
		{ key: "r5", remove: true },
	]);
	assert.equal(host.textContent, "");
	assert.equal(h.committed.length, 0);
});

test("原候选列表以外的人可通过本地查找选中，提交明确人选且不改变其他行", async () => {
	const requests: string[] = [];
	const h = harness(PROPOSAL, {
		lookup: async (q: string) => {
			requests.push(q);
			return {
				people: [{ personId: "X99", name: "合成扩选", role: "合成职位" }],
				total: 1,
				hasMore: false,
			};
		},
	});
	h.picked("X99");
	await findPerson("合成职位");
	assert.deepEqual(requests, ["合成职位"]);
	await click(buttonOf((t) => t.includes("合成扩选")));
	await click(commitButton());
	assert.deepEqual(h.edits, [{ key: "pick-0", personId: "X99" }]);
	assert.deepEqual(h.committed[0]?.operations, [
		ready,
		{ ...joined, personId: "X99" },
	]);
});

test("单人草稿和多人提议一样，点击后才把联系方式加入备注", async () => {
	const { TouchForm } = await import("#/components/person-touches");
	const { permissionsFor, ViewerPermissions } = await import(
		"#/components/viewer-permissions"
	);
	const { abilitiesOf } = await import("#/kernel/auth");
	const { ALL_MODULES } = await import("#/kernel/modules");
	const value = permissionsFor({
		id: "synthetic",
		admin: false,
		touchAssist: true,
		copilot: true,
		abilities: abilitiesOf(
			{ role: "user", poolAccess: "operate" },
			ALL_MODULES,
		),
	});
	const text = "周五回访，邮箱 synthetic@example.test";
	let saved = false;
	await act(async () =>
		root.render(
			<ViewerPermissions value={value}>
				<TouchForm
					draft={async () => ({ touched: null, notes: "周五回访" })}
					save={async () => {
						saved = true;
						return true;
					}}
				/>
			</ViewerPermissions>,
		),
	);
	const memo = host.querySelector("textarea");
	assert.ok(memo);
	await act(async () => {
		Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		)?.set?.call(memo, text);
		memo.dispatchEvent(new Event("input", { bubbles: true }));
	});
	await click(buttonOf((t) => t.includes("整理为联系记录")));
	assert.equal(host.querySelector("blockquote")?.textContent, text);
	assert.equal(host.querySelector("textarea")?.value, "周五回访");
	await click(host.querySelector("summary") ?? undefined);
	await click(
		host.querySelector('button[aria-label$="加入备注"]') ?? undefined,
	);
	assert.match(
		host.querySelector("textarea")?.value ?? "",
		/^周五回访\n.*synthetic@example.test$/,
	);
	assert.equal(saved, false);
});

test("部分项 failed 回执在 proposal 快照刷新后保留，编辑或重新预检后清除", async () => {
	const op0: WorkspaceOp = { kind: "record_touch", personId: "X4", touch };
	const op1: WorkspaceOp = { kind: "record_touch", personId: "X1", touch };
	const base: CopilotStoredProposal = {
		keys: ["op-0", "op-1"],
		operations: [op0, op1],
		previews: [
			preview("record_touch", "ready", "外部丁"),
			preview("record_touch", "ready", "外部甲"),
		],
		digest: "d1",
		ambiguous: [],
	};
	let currentProposal: CopilotStoredProposal = base;
	const previewCalls: WorkspaceOp[][] = [];
	const actions: ProposalActions = {
		edit: async (change) => {
			if ("op" in change) {
				currentProposal = {
					...currentProposal,
					revision: (currentProposal.revision ?? 0) + 1,
					digest: null,
					operations: currentProposal.operations.map((op, i) =>
						currentProposal.keys?.[i] === change.key ? change.op : op,
					),
				};
				act(() =>
					root.render(
						<CopilotProposalCard
							actions={actions}
							proposal={currentProposal}
						/>,
					),
				);
			}
		},
		preview: async (operations) => {
			previewCalls.push(operations);
			const items = operations.map((op, index) =>
				preview(
					op.kind,
					"ready",
					"personId" in op && op.personId === "X1" ? "外部甲" : "外部丁",
					{ index },
				),
			);
			return { items, digest: JSON.stringify([operations, items]) };
		},
		commit: async (operations) => ({
			status: "committed",
			result: {
				applied: operations.length > 1 ? 1 : 0,
				skipped: 0,
				failed: 1,
				receipts: operations.map((op, index) =>
					"personId" in op && op.personId === "X1"
						? {
								index,
								kind: op.kind,
								status: "failed" as const,
								message: "对方资料刚被移除",
							}
						: {
								index,
								kind: op.kind,
								status: "applied" as const,
								message: "已登记联系",
							},
				),
			},
		}),
		refresh: () => {},
	};
	act(() =>
		root.render(
			<CopilotProposalCard actions={actions} proposal={currentProposal} />,
		),
	);
	await click(commitButton());
	assert.match(itemOf("外部甲").textContent ?? "", /对方资料刚被移除/);

	// 模拟 reloadChat() 返回新引用快照：已完成项进 completed，失败项仍在待办且键顺序不同
	const reorderedOp1: WorkspaceOp = {
		touch: {
			notes: touch.notes,
			nextFollowUp: touch.nextFollowUp,
			intent: touch.intent,
			touched: touch.touched,
		},
		personId: op1.personId,
		kind: op1.kind,
	};
	currentProposal = {
		...base,
		revision: 1,
		digest: null,
		operations: [reorderedOp1],
		keys: ["op-1"],
		previews: [preview("record_touch", "ready", "外部甲")],
		completed: [
			{
				key: "op-0",
				op: op0,
				receipt: {
					index: 0,
					kind: "record_touch",
					status: "applied",
					message: "已登记联系",
				},
			},
		],
	};
	act(() =>
		root.render(
			<CopilotProposalCard actions={actions} proposal={currentProposal} />,
		),
	);
	assert.match(
		itemOf("外部甲").textContent ?? "",
		/对方资料刚被移除/,
		"快照刷新后未改动的失败回执应保留",
	);

	// 重新勾选触发 withPreviews 后应清除失败回执
	await click(boxOf(itemOf("外部甲")));
	assert.equal(previewCalls.length, 1);
	assert.doesNotMatch(itemOf("外部甲").textContent ?? "", /对方资料刚被移除/);

	// 再次提交得到失败回执后，修改操作内容应清除旧的失败回执
	await click(commitButton());
	assert.match(itemOf("外部甲").textContent ?? "", /对方资料刚被移除/);
	const revised: WorkspaceOp = {
		...op1,
		touch: { ...touch, notes: "已核实原因" },
	};
	await act(async () => {
		await actions.edit({ key: "op-1", op: revised });
	});
	assert.doesNotMatch(itemOf("外部甲").textContent ?? "", /对方资料刚被移除/);
});

test("TouchForm 整理草稿防重入并透出服务端错误文案", async () => {
	const { TouchForm } = await import("#/components/person-touches");
	const { permissionsFor, ViewerPermissions } = await import(
		"#/components/viewer-permissions"
	);
	const { abilitiesOf } = await import("#/kernel/auth");
	const { ALL_MODULES } = await import("#/kernel/modules");
	const { Toaster } = await import("#/components/ui/toast");
	const value = permissionsFor({
		id: "synthetic",
		admin: false,
		touchAssist: true,
		copilot: true,
		abilities: abilitiesOf(
			{ role: "user", poolAccess: "operate" },
			ALL_MODULES,
		),
	});
	let calls = 0;
	let rejectDraft!: (error: Error) => void;
	await act(async () =>
		root.render(
			<ViewerPermissions value={value}>
				<Toaster />
				<TouchForm
					draft={() => {
						calls++;
						return new Promise((_, reject) => {
							rejectDraft = reject;
						});
					}}
					save={async () => true}
				/>
			</ViewerPermissions>,
		),
	);
	const memo = host.querySelector("textarea");
	assert.ok(memo);
	await act(async () => {
		Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		)?.set?.call(memo, "今天沟通过意向");
		memo.dispatchEvent(new Event("input", { bubbles: true }));
	});
	const draftBtn = buttonOf((t) => t.includes("整理为联系记录"));
	await act(async () => {
		draftBtn.click();
		draftBtn.click();
	});
	assert.equal(calls, 1);
	assert.equal(draftBtn.disabled, true);
	await act(async () => {
		rejectDraft(new Error("AI 服务暂不可用，请稍后再试"));
	});
	await settle();
	assert.match(document.body.textContent ?? "", /AI 服务暂不可用，请稍后再试/);
	assert.equal(draftBtn.disabled, false);

	await act(async () => {
		draftBtn.click();
	});
	await act(async () => {
		rejectDraft(new Error(""));
	});
	await settle();
	assert.match(
		document.body.textContent ?? "",
		/未能生成草稿，原话已保留，可切换为手动填写/,
	);
});
