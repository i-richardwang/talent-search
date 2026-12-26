import "./dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import type { Root } from "react-dom/client";
import type {
	CommitOutcome,
	CopilotSessionDetail,
	WorkspaceOp,
} from "#/kernel/workspace-ops";

const { MotionGlobalConfig } = await import("motion/react");
MotionGlobalConfig.skipAnimations = true;

let recordCopilotCommitImpl: () => Promise<CommitOutcome> = async () => {
	throw new Error("未配置");
};
let loadCopilotSessionCount = 0;

const { mock } = (await import("bun:test" as string)) as {
	mock: { module(id: string, load: () => unknown): void };
};
mock.module("#/surfaces/rpc/workspace-functions", () => ({
	loadApiTokens: async () => [],
	issueApiToken: async () => ({}),
	removeApiToken: async () => {},
	previewWorkspaceOps: async () => ({ items: [], digest: "d" }),
	findCopilotCandidates: async () => ({ people: [], total: 0, hasMore: false }),
	loadCopilotSession: async (): Promise<CopilotSessionDetail> => {
		loadCopilotSessionCount++;
		return {
			id: "s1",
			title: "合成对话",
			searchRootId: null,
			latestTurnId: null,
			running: false,
			createdAt: "2026-12-01T00:00:00.000Z",
			updatedAt: "2026-12-01T00:00:00.000Z",
			messages: [],
			activeRun: null,
		};
	},
	deleteCopilotSession: async () => {},
	editCopilotProposal: async () => null,
	recordCopilotCommit: () => recordCopilotCommitImpl(),
}));

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { WorkspaceContextProvider, useWorkspaceContext } = await import(
	"#/components/workspace-context"
);
const { useCopilotSession } = await import("#/routes/-lib/copilot-session");
const { StaticHistory } = await import("#/routes/-lib/history");

let host: HTMLElement;
let root: Root;

beforeEach(() => {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	loadCopilotSessionCount = 0;
	recordCopilotCommitImpl = async () => {
		throw new Error("未配置");
	};
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	document.body.innerHTML = "";
});

describe("助手提议提交后的会话刷新时机", () => {
	const op: WorkspaceOp = {
		kind: "record_touch",
		personId: "X1",
		touch: {
			touched: "2026-12-01",
			intent: "开放可聊",
			nextFollowUp: null,
			notes: "",
		},
	};

	test("抛错与 drifted 不刷新对话，committed 才刷新对话", async () => {
		let api: ReturnType<typeof useCopilotSession> | undefined;
		function Harness() {
			const ws = useWorkspaceContext();
			api = useCopilotSession({ page: "other" }, () => {});
			return (
				<button
					data-select
					onClick={() => ws?.selectSession("s1")}
					type="button"
				>
					选中
				</button>
			);
		}
		await act(async () => {
			root.render(
				<WorkspaceContextProvider>
					<StaticHistory page={{ rows: [], total: 0, next: null }}>
						<Harness />
					</StaticHistory>
				</WorkspaceContextProvider>,
			);
		});
		await act(async () => {
			host.querySelector<HTMLButtonElement>("[data-select]")?.click();
		});
		await act(async () => {
			await Promise.resolve();
		});
		assert.equal(loadCopilotSessionCount, 1);
		assert.ok(api);
		const session = api;

		recordCopilotCommitImpl = async () => {
			throw new Error("提交失败");
		};
		await assert.rejects(async () => {
			await act(async () => {
				await session.commit("s1", 1, 0, [op], "d", {
					id: "b1",
					keys: ["op-0"],
				});
			});
		}, /提交失败/);
		await act(async () => {
			await Promise.resolve();
		});
		assert.equal(loadCopilotSessionCount, 1, "抛错时不应调用 reloadChat");

		recordCopilotCommitImpl = async () => ({
			status: "drifted",
			plan: { items: [], digest: "d2" },
		});
		await act(async () => {
			await session.commit("s1", 1, 0, [op], "d", { id: "b2", keys: ["op-0"] });
		});
		await act(async () => {
			await Promise.resolve();
		});
		assert.equal(loadCopilotSessionCount, 1, "drifted 时不应调用 reloadChat");

		recordCopilotCommitImpl = async () => ({
			status: "committed",
			result: { applied: 1, skipped: 0, failed: 0, receipts: [] },
		});
		await act(async () => {
			await session.commit("s1", 1, 0, [op], "d", { id: "b3", keys: ["op-0"] });
		});
		await act(async () => {
			await Promise.resolve();
		});
		assert.equal(loadCopilotSessionCount, 2, "committed 时应调用 reloadChat");
	});
});
