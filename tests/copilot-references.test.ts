import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
	type CopilotStreamEvent,
	foldCopilotEvents,
	type SettledReply,
	type WorkspaceOp,
} from "#/kernel/workspace-ops";
import {
	account,
	answerCopilotStep,
	type CopilotTurn,
	ORG,
	seed,
	setup,
} from "./fixture";

const stop = await setup();
after(stop);

const { actorOf } = await import("#/platform/auth/access");
const { pool } = await import("#/platform/db");
const { followCopilotRun, startCopilotRun } = await import(
	"#/agents/workspace/runs"
);
const { resumeConversation, runCopilotTurn } = await import(
	"#/agents/workspace/copilot"
);
const { visiblePeople } = await import("#/capabilities/workspace/references");
const { beginCopilotTurn, finishCopilotTurn, loadCopilotSession } =
	await import("#/capabilities/workspace/sessions");
const { appendCopilotMessage, createCopilotSession } = await import(
	"./seed-helpers"
);

const OUTSIDE = "合成集团乙";
const P1 = "SYNTH-A";
const P2 = "SYNTH-B";

before(async () => {
	await seed([
		{
			personId: P1,
			name: "合成甲",
			org: OUTSIDE,
			segments: [{ title: "合成职位甲", months: 2 }],
		},
		{
			personId: P2,
			name: "合成乙",
			org: ORG,
			segments: [{ title: "合成职位乙", months: 3 }],
		},
	]);
});

async function viewer(id: string, orgs: string[]) {
	await account(id, orgs);
	return actorOf(
		{ id, username: id, name: id, role: null, poolAccess: "operate" },
		{ kind: "session" },
	);
}

async function replay(actor: Awaited<ReturnType<typeof viewer>>, id: string) {
	const follow = await followCopilotRun(actor, id);
	assert.ok(follow);
	const events: CopilotStreamEvent[] = [];
	await follow(0, (_, event) => events.push(event), AbortSignal.timeout(2_000));
	return foldCopilotEvents(events);
}

const body = {
	text: "🌿合成甲与合成乙",
	refs: [
		{ start: 2, end: 5, personId: P1 },
		{ start: 6, end: 9, personId: P2 },
	],
};

test("流式分片跨过人员标记，定稿和下一轮仍能区分两个人", async () => {
	const actor = await viewer("ref-multi", [ORG, OUTSIDE]);
	const turns: CopilotTurn[] = [];
	const release = answerCopilotStep((turn) => {
		turns.push(turn);
		return turns.length === 1 ? "🌿准备确认[[P2]]与[[P1]]" : "先联系[[P1]]";
	});
	try {
		const today = "2026-12-16";
		const userText = "比较这两个人";
		const { session, follow, done } = await startCopilotRun(
			actor,
			{
				today,
				messages: [{ role: "user", text: userText }],
				context: {
					page: "other",
					selectedPeople: [
						{ personId: P1, name: "合成甲" },
						{ personId: P2, name: "合成乙" },
					],
				},
			},
			userText,
		);
		const events: CopilotStreamEvent[] = [];
		await Promise.all([
			follow(0, (_, event) => events.push(event), AbortSignal.timeout(2_000)),
			done,
		]);
		const live = foldCopilotEvents(events.filter((e) => e.type === "text"));
		const settled = foldCopilotEvents(events);
		assert.equal(live.text, "🌿准备确认合成乙与合成甲");
		assert.equal(settled.text, live.text);
		assert.deepEqual(settled.refs, live.refs);
		assert.deepEqual(
			settled.refs?.map((r) => r.personId),
			[P2, P1],
		);
		const detail = await loadCopilotSession(actor, session.id);
		assert.ok(detail);
		const result = await runCopilotTurn(actor, {
			today,
			context: { page: "other" },
			messages: resumeConversation(detail.messages, "先联系前者"),
		});
		assert.equal(result.reply, "先联系合成乙");
		assert.equal(result.refs?.[0]?.personId, P2);
		for (const turn of turns)
			assert.doesNotMatch(turn.body, /合成甲|合成乙|SYNTH-A|SYNTH-B/);
		assert.deepEqual(turns[1]?.assistants, ["🌿准备确认[[P1]]与[[P2]]"]);
	} finally {
		release();
	}
});

test("会话与定稿重放按当前权限展示人名，撤权后隐藏整张含相关预检的卡片", async () => {
	const actor = await viewer("ref-reader", [ORG, OUTSIDE]);
	const { session, run } = await beginCopilotTurn(actor, {
		userText: "整理两条记录",
	});
	const reply: SettledReply = {
		...body,
		status: "done",
		activities: [],
		searches: [],
		proposal: {
			operations: [
				{
					kind: "create_list",
					name: "合成清单",
					brief: "",
					members: [{ personId: P1 }],
				},
			],
			previews: [
				{
					kind: "create_list",
					index: 0,
					target: "合成甲",
					status: "ready",
					diff: [],
				},
			],
			ambiguous: [],
			digest: "a".repeat(64),
		},
	};
	assert.equal(await finishCopilotTurn(actor, run, reply), true);
	const load = async () =>
		(await loadCopilotSession(actor, session.id))?.messages.at(-1);
	assert.deepEqual((await load())?.refs, body.refs);
	assert.deepEqual(await replay(actor, session.id), reply);
	const stranger = await viewer("ref-stranger", [ORG, OUTSIDE]);
	assert.equal(await followCopilotRun(stranger, session.id), null);
	assert.equal(await loadCopilotSession(stranger, session.id), null);
	await pool.query(
		"delete from account_scope where user_id=$1 and org_path=$2",
		[actor.id, OUTSIDE],
	);
	const visible = await visiblePeople(actor, [P1, P2, P2]);
	assert.deepEqual([...visible.keys()], [P2]);
	assert.equal(visible.get(P2)?.name, "合成乙");
	for (const message of [await load(), await replay(actor, session.id)]) {
		assert.ok(message);
		assert.doesNotMatch(JSON.stringify(message), /合成甲|SYNTH-A/);
		assert.equal(message.proposal, null);
		assert.equal(message.refs?.length, 1);
		const ref = message.refs?.[0];
		assert.equal(ref?.personId, P2);
		assert.equal(message.text.slice(ref?.start, ref?.end), "合成乙");
	}
});

test("未定稿的流式引用按当前范围重放，下次发话补记后与中断现场一致", async () => {
	const actor = await viewer("ref-recovery", [ORG]);
	const { session, run } = await beginCopilotTurn(actor, { userText: "整理" });
	const events: CopilotStreamEvent[] = [
		{ type: "text", text: "待确认" },
		{ type: "text", ...body },
	];
	for (const [index, event] of events.entries())
		await pool.query(
			"insert into run_event (run_id,seq,type,payload) values ($1,$2,$3,$4)",
			[run.id, index + 1, event.type, event],
		);
	await pool.query(
		"update run set lease_until=now() - interval '1 second' where id=$1",
		[run.id],
	);
	const half = await replay(actor, session.id);
	assert.equal(half.status, "failed");
	assert.doesNotMatch(JSON.stringify(half), /合成甲|SYNTH-A/);
	assert.match(half.text, /^待确认🌿.*合成乙/);
	const load = async () =>
		(await loadCopilotSession(actor, session.id))?.messages[1];
	const before = await load();
	assert.ok(before && before.id < 0);
	assert.equal(before.text, half.text);
	assert.deepEqual(before.refs, half.refs);
	const next = await beginCopilotTurn(actor, {
		sessionId: session.id,
		userText: "继续",
	});
	const saved = await load();
	assert.ok(saved && saved.id > 0);
	assert.deepEqual({ ...saved, id: before.id }, before);
	await finishCopilotTurn(actor, next.run, { ...half, status: "stopped" });
});

test("引用已失效的联系记录或清单时，历史卡片里的目标与修改前内容一并隐藏", async () => {
	const actor = await viewer("ref-indirect", [ORG]);
	const session = await createCopilotSession(actor, { title: "更新" });
	const operations: WorkspaceOp[] = [
		{
			kind: "revise_touch",
			touchId: 999_999,
			touch: { touched: null, notes: "合成纪要" },
		},
		{ kind: "list_update", listId: crypto.randomUUID(), name: "合成清单" },
	];
	for (const op of operations)
		await appendCopilotMessage(actor, session.id, {
			role: "assistant",
			text: "已整理",
			proposal: {
				operations: [op],
				previews: [
					{
						index: 0,
						kind: op.kind,
						status: "ready",
						target: "旧资料",
						diff: [{ field: "姓名", before: "旧姓名", after: null }],
					},
				],
				ambiguous: [],
				digest: "a".repeat(64),
			},
		});
	const detail = await loadCopilotSession(actor, session.id);
	assert.equal(detail?.messages.length, 2);
	assert.doesNotMatch(
		JSON.stringify(detail),
		/旧姓名|旧资料|合成纪要|合成清单/,
	);
});
