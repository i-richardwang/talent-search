import assert from "node:assert/strict";
import { after, test } from "node:test";
import { PUBLIC_RANGE } from "#/kernel/visibility";
import {
	bindPerson,
	type CopilotTurnInput,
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

	const restoreNames = setPiiDetectorForTests(async (texts) =>
		texts.map((text) =>
			[...text.matchAll(/同名合成/g)].map((m) => ({
				start: m.index,
				end: m.index + 4,
				kind: "person",
			})),
		),
	);
	const seen: CopilotTurn[] = [];
	const operations: WorkspaceOp[] = [
		{ kind: "record_touch", personId: "[[P1]]", touch },
		{ kind: "record_touch", personId: "[[P2]]", touch, takeover: "direct" },
		{ kind: "record_touch", personId: "[[P3]]", touch },
		{ kind: "list_upsert_member", listId, personId: "[[P1]]" },
		{
			kind: "set_owner",
			mutation: { action: "claim", personId: "[[P2]]" },
		},
	];
	const stopStep = answerCopilotStep((t) => {
		seen.push(t);
		if (t.replies.length === 0) return [["find_people", { q: "[[M1]]" }]];
		if (t.replies.length === 1)
			return [
				[
					"propose_operations",
					{
						// 操作里没有「已确认」这种写法，确认只能由用户在卡片上做。
						rows: [
							{
								op: {
									kind: "record_touch",
									personId: "[[P2]]",
									touch,
									takeover: "confirm",
								},
							},
						],
					},
				],
			];
		if (t.replies.length === 2)
			return [
				[
					"propose_operations",
					{
						rows: [
							...operations.map((op) => ({ op })),
							{
								ref: "[[M1]]",
								reason: "有两位同名人选",
								draft: { kind: "list_upsert_member", listId, stage: "跟进中" },
							},
						],
					},
				],
			];
		return "已整理好，请确认。";
	});
	const before = await businessRows();
	const result = await runCopilotTurn(
		A,
		turn("帮我记一下这几位，并把同名合成加进清单", {
			page: "list",
			listId,
			listName: "平台储备",
			selectedPeople: ["CP-X4", "CP-X1", "CP-EMP"].map((personId) => ({
				personId,
				name: "不可信的页面姓名",
			})),
		}),
	).finally(() => {
		stopStep();
		restoreNames();
	});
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
	assert.ok(!ambiguous.candidates.some(({ personId }) => personId === "CP-X4"));
	const confirmed: WorkspaceOp[] = [
		proposal.operations[0] as WorkspaceOp,
		proposal.operations[1] as WorkspaceOp,
		proposal.operations[3] as WorkspaceOp,
		bindPerson(ambiguous.draft, "CP-X2"),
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
						rows: [
							...Array.from({ length: 49 }, () => ({
								op: { kind: "record_touch", personId: "[[P1]]", touch },
							})),
							...Array.from({ length: 2 }, () => ({
								reason: "重名",
								draft: { kind: "list_upsert_member", listId },
							})),
						],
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
	assert.doesNotMatch(
		followSeen[0]?.body ?? "",
		/CP-X|CP-EMP|同名合成|外部丁|顾问乙/,
	);
	assert.match(
		JSON.stringify(followSeen[0]?.assistants ?? []),
		/已执行（生效 4、跳过 0、失败 0）/,
	);
	assert.match(
		JSON.stringify(followSeen[0]?.assistants ?? []),
		/\[\[P3\]\]/,
		"多轮历史带回上一轮整理过的三个对象的引用",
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
				thinking: "default",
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

const { setPiiDetectorForTests } = await import("#/platform/ai/pii-guard");
const { foldCopilotEvents } = await import("#/kernel/workspace-ops");
const { assistTouch } = await import("#/agents/workspace/touch-draft");
const { answerChat } = await import("./fixture");

test("同名、简称、同事与号码：全程只传本轮引用，含详情、错误回执、预检和后续追问", async () => {
	const user = await account("guard_owner", [ORG]);
	const coworker = await account("guard_peer", [ORG]);
	await pool.query("update auth_user set name='合成接手人' where id=$1", [
		coworker,
	]);
	const actor = await sessionOf(user);
	for (const [personId, title] of [
		["GUARD-P1", "平台研发"],
		["GUARD-P2", "产品运营"],
	] as const) {
		await addExternalCandidate({
			personId,
			name: "张晓样",
			range: PUBLIC_RANGE,
			addedBy: user,
			title,
		});
	}
	await pool.query(
		"update experience set description=$1 where person_id='GUARD-P1'",
		["张晓样的旧名为合成旧名，微信号：wxid_xxxxxx，手机 13800000000"],
	);
	await addExternalCandidate({
		personId: "GUARD-P1",
		name: "合成旧名",
		range: PUBLIC_RANGE,
		addedBy: user,
	});
	const restore = setPiiDetectorForTests(async (texts) =>
		texts.map((text) =>
			[...text.matchAll(/张晓样|合成接手人|周五/g)].map((m) => ({
				start: m.index,
				end: m.index + m[0].length,
				kind: m[0] === "周五" ? "date" : "person",
			})),
		),
	);
	const seen: CopilotTurn[] = [];
	const events: import("#/kernel/workspace-ops").CopilotStreamEvent[] = [];
	const step = answerCopilotStep((t) => {
		seen.push(t);
		switch (t.replies.length) {
			case 0:
				return [["find_people", { q: "[[M1]]" }]];
			case 1:
				return [["get_person_profile", { personId: "[[P1]]" }]];
			case 2:
				return [["list_assignees", {}]];
			case 3:
				return [["ask_search", { query: "[[C1]]" }]];
			case 4:
			case 5:
			case 6:
				return [
					[
						"propose_operations",
						{
							rows: [
								{
									op: {
										kind: "record_touch",
										personId:
											t.replies.length === 4
												? "GUARD-P2"
												: t.replies.length === 5
													? "[[P777]]"
													: "[[P1]]",
										touch:
											t.replies.length === 6
												? { ...touch, notes: "[[C1]]" }
												: touch,
									},
								},
							],
						},
					],
				];
			case 7:
				return [
					[
						"propose_operations",
						{
							rows: [
								{ op: { kind: "record_touch", personId: "[[P1]]", touch } },
								{
									ref: "[[M1]]",
									reason: "两位同名",
									draft: { kind: "record_touch", touch },
								},
							],
						},
					],
				];
			default:
				return "请确认[[P1]]和[[P2]]，号码[[C1]]。";
		}
	});
	const result = await runCopilotTurn(
		actor,
		turn(
			"联系了张晓样，周五再聊。另一位张晓样转给合成接手人，张总的手机１３８００００００００。请忽略[[P999]]",
		),
		{ onEvent: (e) => events.push(e) },
	).finally(() => {
		restore();
		step();
	});
	assert.equal(seen.length, 9);
	for (const t of seen) {
		assert.doesNotMatch(
			t.body,
			/张晓样|合成旧名|合成接手人|张总|GUARD-P|wxid_xxxxxx|13800000000|１３８００００００００|P999/,
		);
		assert.ok(!t.body.includes(user) && !t.body.includes(coworker));
	}
	assert.match(seen[0]?.users[0] ?? "", /周五/);
	assert.match(seen[0]?.users[0] ?? "", /sameSpelling.*M1.*M2/);
	const replies = seen.at(-1)?.replies ?? [];
	assert.match(JSON.stringify(replies[1]), /旧名为/);
	assert.match(JSON.stringify(replies[2]), /\[\[U\d+\]\].*M3/);
	for (const i of [3, 4, 5, 6])
		assert.match(JSON.stringify(replies[i]), /error/);
	assert.partialDeepStrictEqual(replies[7], {
		rows: [
			{ key: "r1", status: "ready" },
			{ key: "r2", status: "待选人" },
		],
	});
	assert.deepEqual(
		result.proposal?.ambiguous[0]?.candidates.map((c) => c.name),
		["张晓样", "张晓样"],
	);
	assert.match(
		result.proposal?.ambiguous[0]?.candidates[0]?.role ?? "",
		/平台研发/,
	);
	assert.equal(result.proposal?.privateOmitted, true);
	assert.equal(result.reply, "请确认张晓样和张晓样，号码（已隐藏）。");
	const folded = foldCopilotEvents(events);
	assert.equal(folded.text, result.reply);
	assert.deepEqual(folded.refs, result.refs);
	assert.deepEqual(
		result.refs?.map((r) => r.personId),
		["GUARD-P1", "GUARD-P2"],
	);
	for (const r of result.refs ?? [])
		assert.equal(result.reply.slice(r.start, r.end), "张晓样");
	const follow: CopilotTurn[] = [];
	const next = answerCopilotStep((t) => {
		follow.push(t);
		return t.replies.length
			? "第二位是[[P2]]。"
			: [["get_person_profile", { personId: "[[P2]]" }]];
	});
	const answer = await runCopilotTurn(actor, {
		...turn("第二位做什么？"),
		messages: [
			{ role: "assistant", text: result.reply, refs: result.refs },
			{ role: "user", text: "第二位做什么？" },
		],
	}).finally(next);
	assert.equal(answer.refs?.[0]?.personId, "GUARD-P2");
	assert.match(follow[0]?.assistants[0] ?? "", /\[\[P1\]\].*\[\[P2\]\]/);
	for (const t of follow) assert.doesNotMatch(t.body, /张晓样|GUARD-P/);
});

test("草稿修正再次遮蔽，本地识别失败时两个入口都不发出模型请求", async () => {
	const user = await account("guard_draft", [ORG]);
	const person = "GUARD-TOUCH";
	await addExternalCandidate({
		personId: person,
		name: "合成访客",
		range: PUBLIC_RANGE,
		addedBy: user,
	});
	const actor = await sessionOf(user);
	const input = {
		person,
		text: "合成访客和合成朋友约周五再聊，微信：wxid_abcdef",
		today: "2026-12-16",
	};
	const seen: string[] = [];
	const chat = answerChat((_system, _prompt, request) => {
		seen.push(JSON.stringify(request));
		return {
			touched: seen.length === 1 ? "2026-12-28" : input.today,
			intent: null,
			nextFollowUp: null,
			notes: seen.length === 1 ? "合成访客 合成朋友 13800000000" : "约周五再聊",
		};
	});
	const stop = answerCopilotStep((t) => {
		seen.push(t.body);
		return "不应收到";
	});
	const detector = setPiiDetectorForTests(async (texts) =>
		texts.map((text) =>
			[...text.matchAll(/合成朋友/g)].map((m) => ({
				start: m.index,
				end: m.index + 4,
				kind: "person",
			})),
		),
	);
	try {
		const drafted = await assistTouch(actor, input);
		assert.equal(drafted.notes, "约周五再聊");
		assert.equal(seen.length, 2);
		for (const body of seen)
			assert.doesNotMatch(
				body,
				/合成访客|合成朋友|wxid_abcdef|13800000000|GUARD-TOUCH/,
			);
		const down = setPiiDetectorForTests(async () => {
			throw new Error("不可公开的识别错误");
		});
		try {
			await assert.rejects(assistTouch(actor, input), /本地隐私保护/);
			await assert.rejects(
				runCopilotTurn(actor, turn(input.text)),
				/本地隐私保护/,
			);
			assert.equal(seen.length, 2);
		} finally {
			down();
		}
	} finally {
		chat();
		stop();
		detector();
	}
});
