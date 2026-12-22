import assert from "node:assert/strict";
import { after, test } from "node:test";
import { PUBLIC_RANGE } from "#/kernel/visibility";
import {
	type CopilotTurnInput,
	resolveAmbiguous,
	type WorkspaceOp,
} from "#/kernel/workspace-ops";
import {
	account,
	addExternalCandidate,
	answerCopilotStep,
	type CopilotTurn,
	ORG,
	seed,
	setup,
} from "./fixture";

const stop = await setup();
after(stop);

const { pool } = await import("#/platform/db");
const { actorOf } = await import("#/platform/auth/access");
const { poolAccessOf } = await import("#/kernel/auth");
const { profileConfigured, resolveEndpoint } = await import(
	"#/platform/ai/router"
);
const copilotEndpoint = () => resolveEndpoint("copilot");
const copilotConfigured = () => profileConfigured("copilot");
const { runCopilotTurn } = await import("#/agents/workspace/copilot");
const { commitCommands: commit, planCommands } = await import(
	"#/capabilities/executor"
);
const commitCommands = async (...args: Parameters<typeof commit>) => {
	const outcome = await commit(...args);
	assert.ok(outcome.status === "committed");
	return outcome.result;
};

async function sessionOf(id: string) {
	const {
		rows: [row],
	} = await pool.query<{
		name: string;
		username: string;
		role: string | null;
		access: string;
	}>(
		"select name,username,role,external_pool_access as access from auth_user where id=$1",
		[id],
	);
	assert.ok(row);
	return actorOf(
		{ id, ...row, poolAccess: poolAccessOf(row.access) },
		{ kind: "session" },
	);
}

async function businessRows() {
	const { rows } = await pool.query<{ n: string }>(
		`select (select count(*) from person_touch)::text || '/' ||
		 (select count(*) from person_owner)::text || '/' ||
		 (select count(*) from sourcing_list_member)::text || '/' ||
		 (select count(*) from sourcing_list)::text || '/' ||
		 (select count(*) from audit_event where action='workspace-op')::text as n`,
	);
	return rows[0]?.n;
}

const turn = (
	text: string,
	context: CopilotTurnInput["context"] = { page: "other" },
): CopilotTurnInput => ({
	messages: [{ role: "user", text }],
	context,
	today: "2026-12-16",
});

const touch = { touched: "2026-12-15", intent: "开放可聊" as const, notes: "" };

test("AI 助手：先查后提，四种预检状态与重名待选，确认前不写业务数据，确认后执行并留审计", async () => {
	const opA = await account("cp_a", [ORG]);
	const opB = await account("cp_b", [ORG]);
	await pool.query("update auth_user set name='顾问甲' where id=$1", [opA]);
	await pool.query("update auth_user set name='顾问乙' where id=$1", [opB]);
	await seed([
		{
			personId: "CP-EMP",
			name: "在职合成",
			org: ORG,
			segments: [{ title: "合成工程师", months: 12 }],
		},
	]);
	for (const [personId, name, title] of [
		["CP-X1", "外部甲", "架构师"],
		["CP-X2", "同名合成", "后端工程师"],
		["CP-X3", "同名合成", "测试工程师"],
		["CP-X4", "外部丁", "产品经理"],
	] as const)
		await addExternalCandidate({
			personId,
			name,
			title,
			range: PUBLIC_RANGE,
			addedBy: opA,
		});
	const A = await sessionOf(opA);
	const B = await sessionOf(opB);
	assert.equal(
		(
			await commitCommands(B, "ui", [
				{ kind: "record_touch", personId: "CP-X1", touch },
			])
		).applied,
		1,
	);
	const created = await commitCommands(A, "ui", [
		{ kind: "create_list", name: "平台储备", brief: "" },
	]);
	const listId = created.receipts[0]?.listId;
	assert.ok(listId);

	const seen: CopilotTurn[] = [];
	const operations: WorkspaceOp[] = [
		{ kind: "record_touch", personId: "CP-X4", touch },
		{ kind: "record_touch", personId: "CP-X1", touch, takeover: "direct" },
		{ kind: "record_touch", personId: "CP-EMP", touch },
		{ kind: "list_upsert_member", listId, personId: "CP-X4" },
		{
			kind: "set_owner",
			mutation: { action: "claim", personId: "CP-X1" },
		},
	];
	const stopStep = answerCopilotStep((t) => {
		seen.push(t);
		if (t.replies.length === 0) return [["find_people", { q: "同名合成" }]];
		if (t.replies.length === 1)
			return [
				[
					"propose_operations",
					{
						// 操作里没有「已确认」这种写法，确认只能由用户在卡片上做。
						operations: [
							{
								kind: "record_touch",
								personId: "CP-X1",
								touch,
								takeover: "confirm",
							},
						],
					},
				],
			];
		if (t.replies.length === 2) {
			const { people } = t.replies[0] as {
				people: { personId: string; name: string; role: string }[];
			};
			return [
				[
					"propose_operations",
					{
						operations,
						ambiguous: [
							{
								reason: "有两位同名合成",
								candidates: people.map(({ personId, name, role }) => ({
									personId,
									name,
									role,
								})),
								draft: { kind: "list_upsert_member", listId, stage: "跟进中" },
							},
						],
					},
				],
			];
		}
		return "已整理好，请确认。";
	});
	const before = await businessRows();
	const result = await runCopilotTurn(
		A,
		turn("帮我记一下这几位，并把同名合成加进清单", {
			page: "list",
			listId,
			listName: "平台储备",
		}),
	).finally(stopStep);
	assert.equal(await businessRows(), before, "确认前不写任何业务数据");
	assert.match(
		String((seen[2]?.replies[1] as { error?: string })?.error ?? ""),
		/参数不正确/,
		"模型试图传入 takeover: confirm 时应被结构契约拒绝",
	);

	assert.equal(result.reply, "已整理好，请确认。");
	const proposal = result.proposal;
	assert.ok(proposal);
	assert.deepEqual(
		proposal.previews.map((p) => p.status),
		["ready", "needs_confirm", "blocked", "ready", "ready"],
		"预检按前面操作确认后的状态往下算：接管排在前面，后面的认领不再重复要求确认",
	);
	assert.equal(
		proposal.operations[1]?.kind === "record_touch" &&
			proposal.operations[1].takeover,
		"direct",
	);
	assert.equal(
		proposal.digest,
		(await planCommands(A, "copilot", proposal.operations)).digest,
		"提议带着整批预检的指纹",
	);
	assert.equal(proposal.previews[2]?.reason, "在职员工不登记联系");
	assert.deepEqual(
		proposal.ambiguous[0]?.candidates.map((c) => c.personId).sort(),
		["CP-X2", "CP-X3"],
	);
	const tools = seen[0]?.tools ?? [];
	assert.ok(tools.includes("find_people") && tools.includes("list_assignees"));
	assert.ok(tools.includes("propose_operations"));
	assert.ok(!tools.includes("commit_operations"));
	assert.ok(!tools.includes("preview_operations"));
	assert.doesNotMatch(seen[0]?.system ?? "", /平台储备|2026-12-21/);
	assert.match(seen[0]?.users.at(-1) ?? "", /平台储备/);
	assert.match(seen[0]?.users.at(-1) ?? "", /2026-12-21/, "下周一按今天算好");

	const ambiguous = proposal.ambiguous[0];
	assert.ok(ambiguous);
	assert.throws(() => resolveAmbiguous(ambiguous, "CP-X4"));
	const confirmed: WorkspaceOp[] = [
		operations[0] as WorkspaceOp,
		operations[1] as WorkspaceOp,
		operations[3] as WorkspaceOp,
		resolveAmbiguous(ambiguous, "CP-X2"),
	];
	const { digest } = await planCommands(A, "ui", confirmed);
	const done = await commitCommands(A, "ui", confirmed, {
		expectedDigest: digest,
	});
	assert.deepEqual(
		done.receipts.map((r) => r.status),
		["applied", "applied", "applied", "applied"],
	);
	const { rows: audits } = await pool.query<{ person_ids: string[] }>(
		"select person_ids from audit_event where user_id=$1 and action='workspace-op' order by id desc limit 1",
		[opA],
	);
	assert.deepEqual(audits[0]?.person_ids.sort(), ["CP-X1", "CP-X2", "CP-X4"]);
	const { rows: stage } = await pool.query<{ stage: string }>(
		"select stage from sourcing_list_member where list_id=$1 and person_id='CP-X2'",
		[listId],
	);
	assert.equal(stage[0]?.stage, "跟进中");

	// 多轮追问：上一轮的提案内容与已执行状态透传进模型历史，且超 50 项（含重名）的提案会被拒绝。
	const followSeen: CopilotTurn[] = [];
	const stopFollow = answerCopilotStep((t) => {
		followSeen.push(t);
		if (t.replies.length === 0)
			return [
				[
					"propose_operations",
					{
						operations: Array.from({ length: 49 }, () => ({
							kind: "record_touch",
							personId: "CP-X4",
							touch,
						})),
						ambiguous: Array.from({ length: 2 }, () => ({
							reason: "重名",
							candidates: [
								{ personId: "CP-X2", name: "同名合成", role: "后端" },
								{ personId: "CP-X3", name: "同名合成", role: "测试" },
							],
							draft: { kind: "list_upsert_member", listId },
						})),
					},
				],
			];
		return "操作太多，请分批处理。";
	});
	const followResult = await runCopilotTurn(A, {
		messages: [
			{ role: "user", text: "帮我记一下这几位" },
			{
				role: "assistant",
				text: "已整理好，请确认。",
				proposal: {
					operations: confirmed,
					committed: {
						applied: done.applied,
						skipped: done.skipped,
						failed: done.failed,
					},
				},
			},
			{ role: "user", text: "顺便把刚才那几位都改一下" },
		],
		context: { page: "list", listId, listName: "平台储备" },
		today: "2026-12-16",
	}).finally(stopFollow);
	assert.equal(followResult.proposal, null);
	assert.match(
		JSON.stringify(followSeen[0]?.assistants ?? []),
		/已执行（生效 4、跳过 0、失败 0）/,
	);
	assert.match(
		JSON.stringify(followSeen[0]?.assistants ?? []),
		/CP-X2/,
		"多轮历史带回上一轮整理过的对象",
	);
	assert.match(
		String((followSeen[1]?.replies[0] as { error?: string })?.error ?? ""),
		/单次最多整理 50 项操作/,
	);
});

test("AI 助手：不负责外部候选人的账号拿不到跟进类查询，也不被引导去登记联系；端点不可用时给出中文提示", async () => {
	const coe = await account("cp_coe", [ORG]);
	await pool.query(
		"update auth_user set external_pool_access='none' where id=$1",
		[coe],
	);
	const COE = await sessionOf(coe);
	const seen: CopilotTurn[] = [];
	const stopStep = answerCopilotStep((t) => {
		seen.push(t);
		return "你目前有这些清单。";
	});
	const result = await runCopilotTurn(COE, turn("我有哪些清单")).finally(
		stopStep,
	);
	assert.deepEqual(result, {
		reply: "你目前有这些清单。",
		proposal: null,
		searches: [],
	});
	const tools = seen[0]?.tools ?? [];
	assert.ok(tools.includes("list_sourcing_lists"));
	for (const name of [
		"list_candidates",
		"list_follow_ups",
		"list_assignees",
		"commit_operations",
	])
		assert.ok(!tools.includes(name), name);
	assert.doesNotMatch(seen[0]?.system ?? "", /record_touch|set_owner/);

	await assert.rejects(
		runCopilotTurn(COE, turn("我有哪些清单")),
		/AI 助手暂时没有回应，请稍后再试/,
	);
});

test("AI 助手端点：COPILOT 没配时借用 LLM，密钥跟随地址所在一档，都没有时不可用", () => {
	const saved = { ...process.env };
	try {
		const llm = process.env.LLM_BASE_URL;
		assert.deepEqual(
			[copilotEndpoint().baseURL, copilotEndpoint().model],
			[llm, "fake"],
		);
		assert.equal(copilotEndpoint().timeoutMs, 60_000);
		Object.assign(process.env, {
			TOUCH_BASE_URL: "http://touch.invalid",
			TOUCH_MODEL: "touch-model",
			TOUCH_API_KEY: "touch-key",
		});
		assert.deepEqual(
			[copilotEndpoint().baseURL, copilotEndpoint().model],
			[llm, "fake"],
			"已退役的 TOUCH_* 不再参与选择",
		);
		Object.assign(process.env, {
			COPILOT_BASE_URL: "http://copilot.invalid",
			COPILOT_API_KEY: "copilot-key",
			COPILOT_TIMEOUT_MS: "5000",
		});
		assert.equal(
			copilotEndpoint().model,
			undefined,
			"独立配置 COPILOT_BASE_URL 时不得借用 LLM_MODEL",
		);
		assert.equal(copilotConfigured(), false);
		process.env.COPILOT_MODEL = "copilot-model";
		const { baseURL, apiKey, thinking, model, timeoutMs, tier, zone } =
			copilotEndpoint();
		assert.deepEqual(
			{ baseURL, apiKey, thinking, model, timeoutMs, tier, zone },
			{
				baseURL: "http://copilot.invalid",
				apiKey: "copilot-key",
				thinking: undefined,
				model: "copilot-model",
				timeoutMs: 5000,
				tier: "COPILOT",
				zone: "workspace",
			},
		);
		assert.ok(copilotConfigured());
		for (const key of [
			"COPILOT_BASE_URL",
			"COPILOT_MODEL",
			"LLM_BASE_URL",
			"LLM_MODEL",
		])
			delete process.env[key];
		assert.equal(copilotConfigured(), false);
	} finally {
		for (const key of Object.keys(process.env))
			if (!(key in saved)) delete process.env[key];
		Object.assign(process.env, saved);
	}
});
