import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
	bindPerson,
	type CopilotAmbiguous,
	type CopilotProposalSource,
	type CopilotStoredProposal,
	proposalRows,
	remainingProposal,
	remainingProposalKeys,
	type WorkspaceOp,
} from "#/kernel/workspace-ops";
import {
	account,
	addExternalCandidate,
	answerCopilotStep,
	ORG,
	setup,
} from "./fixture";

after(await setup());
const { pool } = await import("#/platform/db");
const { actorOf } = await import("#/platform/auth/access");
const { planCommands, proposeSchemaFor } = await import(
	"#/capabilities/executor"
);
const { commitCopilotProposal, editCopilotDraft } = await import(
	"#/capabilities/workspace/commit"
);
const { loadCopilotSession } = await import(
	"#/capabilities/workspace/sessions"
);
const { appendCopilotMessage, createCopilotSession } = await import(
	"./seed-helpers"
);

const { editRows } = await import("#/capabilities/workspace/proposals");
async function selectCopilotPerson(
	actor: Parameters<typeof editCopilotDraft>[0],
	{
		sessionId,
		messageId,
		key,
		personId,
	}: { sessionId: string; messageId: number; key: string; personId: string },
) {
	const card = (await loadCopilotSession(actor, sessionId))?.messages.find(
		(m) => m.id === messageId,
	)?.proposal;
	return editCopilotDraft(actor, {
		sessionId,
		messageId,
		revision: card?.revision ?? 0,
		change: { key, personId },
	});
}
const id = await account("partial_owner", [ORG]);
const actor = actorOf(
	{ id, name: id, username: id, role: null, poolAccess: "operate" },
	{ kind: "session" },
);
const { id: sessionId } = await createCopilotSession(actor, {
	title: "合成分批提议",
});

before(async () => {
	for (const personId of ["PA1", "PA2", "PA3"])
		await addExternalCandidate({
			personId,
			name: "合成同名",
			range: { visibility: "org", orgPath: ORG },
			addedBy: id,
		});
});

async function proposal(
	operations: WorkspaceOp[],
	ambiguous: CopilotAmbiguous[] = [],
	sources?: Record<string, CopilotProposalSource>,
	stored?: CopilotStoredProposal,
) {
	const { items: previews, digest } = operations.length
		? await planCommands(actor, "copilot", operations)
		: { items: [], digest: null };
	const messageId = await appendCopilotMessage(actor, sessionId, {
		role: "assistant",
		text: "请确认",
		proposal: stored ?? { operations, ambiguous, previews, digest, sources },
	});
	const read = async () => {
		const detail = await loadCopilotSession(actor, sessionId);
		const stored = detail?.messages.find((m) => m.id === messageId)?.proposal;
		assert.ok(stored);
		return stored;
	};
	const request = async (
		keys: string[],
		ops: WorkspaceOp[],
		revision?: number,
	) => ({
		revision: revision ?? (await read()).revision ?? 0,
		sessionId,
		messageId,
		operations: ops,
		batch: { keys, id: crypto.randomUUID() },
		digest: (await planCommands(actor, "ui", ops)).digest,
	});
	return { read, request, messageId };
}

test("按勾选分批确认，重复请求重放，旧卡片搭带已完成项时整批拒绝", async () => {
	const list = (name: string): WorkspaceOp => ({
		kind: "create_list",
		name,
		brief: "",
	});
	const a = list("合成一组");
	const b = list("合成二组");
	const { read, request } = await proposal([a, b]);
	const first = await request(["op-1"], [b]);
	const stale = await request(["op-0", "op-1"], [a, b]);
	await assert.rejects(
		commitCopilotProposal(actor, await request(["op-1"], [a])),
		/不一致/,
	);
	await assert.rejects(
		commitCopilotProposal(actor, await request(["op-0", "op-0"], [a, a])),
		/不一致/,
	);
	const [done, again] = await Promise.all([
		commitCopilotProposal(actor, first),
		commitCopilotProposal(actor, first),
	]);
	assert.ok(done.status === "committed");
	assert.deepEqual(again, done);
	const partial = await read();
	assert.equal(partial.committed, undefined);
	assert.deepEqual(
		partial.completed?.map((it) => it.key),
		["op-1"],
	);
	assert.deepEqual(remainingProposal(partial), {
		operations: [a],
		ambiguous: [],
	});
	await assert.rejects(commitCopilotProposal(actor, stale), /已.*执行/);
	assert.equal(
		(await pool.query("select id from sourcing_list where owner_id=$1", [id]))
			.rowCount,
		1,
	);
	const second = await request(["op-0"], [a]);
	const latest = await commitCopilotProposal(actor, {
		...second,
		digest: "0".repeat(64),
	});
	assert.equal(latest.status, "drifted");
	assert.deepEqual(remainingProposal(await read()), {
		operations: [a],
		ambiguous: [],
	});
	await commitCopilotProposal(actor, second);
	const full = await read();
	assert.equal(full.completed, undefined);
	assert.deepEqual(full.committed, { applied: 2, skipped: 0, failed: 0 });
	assert.deepEqual(full.committedOps, [b, a]);
	assert.deepEqual(
		full.receipts?.map((it) => it.index),
		[0, 1],
	);
	assert.deepEqual(await commitCopilotProposal(actor, first), done);
	assert.equal(
		(
			await pool.query(
				"select id from audit_event where user_id=$1 and action='workspace-op' and channel='copilot'",
				[id],
			)
		).rowCount,
		2,
	);
});

const touch = { touched: null, notes: "合成纪要" };
const same = (groupKey: string): CopilotAmbiguous => ({
	groupKey,
	reason: "两位合成同名",
	candidates: ["PA1", "PA2"].map((personId) => ({
		personId,
		name: "合成同名",
		role: personId,
	})),
	draft: { kind: "record_touch", touch },
});

test("同一处提及跨批次沿用人选，另一处同名可独立选择，用户可手动改纪要", async () => {
	const first = same("a");
	const next = same("a");
	const other = same("b");
	const { draft, reason, candidates } = first;
	const schema = proposeSchemaFor(actor);
	assert.ok(schema?.safeParse({ rows: [{ draft, reason }] }).success);
	assert.equal(
		schema.safeParse({ rows: [{ draft, reason, candidates }] }).success,
		false,
	);
	const { read, request, messageId } = await proposal([], [first, next, other]);
	const a = bindPerson(first.draft, "PA1");
	const b = bindPerson(next.draft, "PA2");
	assert.ok(a.kind === "record_touch");
	const edited = { ...a, touch: { ...touch, notes: "手动补充合成纪要" } };
	await assert.rejects(
		commitCopilotProposal(
			actor,
			await request(["pick-0"], [{ ...a, personId: "PA3" }]),
		),
		/不一致/,
	);
	await selectCopilotPerson(actor, {
		sessionId,
		messageId,
		key: "pick-0",
		personId: "PA1",
	});
	await assert.rejects(
		commitCopilotProposal(
			actor,
			await request(["pick-0"], [{ ...a, takeover: "direct" }]),
		),
		/不一致/,
	);
	await assert.rejects(
		commitCopilotProposal(actor, await request(["pick-0", "pick-1"], [a, b])),
		/不一致/,
	);
	await assert.rejects(
		commitCopilotProposal(actor, await request(["pick-0"], [edited])),
		/不一致/,
	);
	await editCopilotDraft(actor, {
		sessionId,
		messageId,
		revision: 1,
		change: { key: "pick-0", op: edited },
	});
	const selected = await request(["pick-0"], [edited]);
	await commitCopilotProposal(actor, selected);
	assert.deepEqual(remainingProposal(await read()), {
		operations: [a],
		ambiguous: [other],
	});
	await assert.rejects(
		commitCopilotProposal(actor, await request(["pick-1"], [b])),
		/不一致/,
	);
	await assert.rejects(
		commitCopilotProposal(actor, { ...selected, operations: [a] }),
		/已经执行/,
	);
	await selectCopilotPerson(actor, {
		sessionId,
		messageId,
		key: "pick-2",
		personId: "PA2",
	});
	const rest = await request(["pick-1", "pick-2"], [a, b]);
	await commitCopilotProposal(actor, rest);
	assert.deepEqual((await read()).committedOps, [edited, a, b]);
	const { rows } = await pool.query(
		"select person_id,notes from person_touch where author_id=$1 order by id",
		[id],
	);
	assert.deepEqual(rows, [
		{ person_id: "PA1", notes: edited.touch.notes },
		{ person_id: "PA1", notes: touch.notes },
		{ person_id: "PA2", notes: touch.notes },
	]);
});

test("权限收窄后，旧卡片不能执行，也不能重放人员回执", async () => {
	const a = bindPerson(same("a").draft, "PA1");
	const { request } = await proposal([a, a]);
	const first = await request(["op-0"], [a]);
	await commitCopilotProposal(actor, first);
	const second = await request(["op-1"], [a]);
	await assert.rejects(
		commitCopilotProposal(actor, {
			...second,
			batch: { ...second.batch, id: first.batch.id },
		}),
		/已经执行/,
	);
	await pool.query("delete from account_scope where user_id=$1", [id]);
	try {
		await assert.rejects(commitCopilotProposal(actor, first), /不可见/);
		await assert.rejects(commitCopilotProposal(actor, second), /不可见/);
	} finally {
		await pool.query(
			"insert into account_scope(user_id,org_path) values($1,$2)",
			[id, ORG],
		);
	}
});

test("十二条联系先办十一条，隔多轮再续办改选，只有一份能执行的提议", {
	timeout: 20000,
}, async () => {
	const { runCopilotTurn, resumeConversation } = await import(
		"#/agents/workspace/copilot"
	);
	const { setPiiDetectorForTests } = await import("#/platform/ai/pii-guard");
	const names = Array.from(
		{ length: 11 },
		(_, i) => `合成访客${String(i).padStart(2, "0")}`,
	);
	for (const [i, name] of names.entries())
		await addExternalCandidate({
			personId: `TWELVE-${i}`,
			name,
			range: { visibility: "org", orgPath: ORG },
			addedBy: id,
		});
	const turnText = [...names, "合成同名"]
		.map((n, i) => `${n}，已聊第${i + 1}个岗位`)
		.join("。");
	const detector = setPiiDetectorForTests(async (texts) =>
		texts.map((text) =>
			[...text.matchAll(/合成访客\d{2}|合成同名/g)].map((m) => ({
				start: m.index,
				end: m.index + m[0].length,
				kind: "person",
			})),
		),
	);
	const sent: string[] = [];
	const stop = answerCopilotStep((t) => {
		sent.push(t.body);
		if (!t.replies.length)
			return Array.from({ length: 12 }, (_, i): [string, unknown] => [
				"find_people",
				{ q: `[[M${i + 1}]]` },
			]);
		if (t.replies.length > 12) return "已整理，请核对最后一位。";
		const groups = t.replies as {
			people: { personId: string; name: string; role: string }[];
		}[];
		return [
			[
				"propose_operations",
				{
					rows: [
						...groups.slice(0, 11).map(({ people }, i) => ({
							ref: `[[M${i + 1}]]`,
							op: {
								kind: "record_touch",
								personId: people[0]?.personId,
								touch: { notes: `已聊第${i + 1}个岗位` },
							},
						})),
						{
							reason: "重名",
							ref: "[[M12]]",
							draft: {
								kind: "record_touch",
								touch: { notes: "已聊第12个岗位" },
							},
						},
					],
				},
			],
		];
	});
	const result = await runCopilotTurn(actor, {
		messages: [{ role: "user", text: turnText }],
		context: { page: "other" },
		today: "2026-12-16",
	}).finally(() => {
		stop();
		detector();
	});
	assert.equal(sent.length, 3);
	for (const body of sent)
		assert.doesNotMatch(body, /合成访客|合成同名|TWELVE-|PA[123]/);
	assert.ok(result.proposal);
	const { operations, ambiguous } = result.proposal;
	assert.equal(operations.length, 11);
	assert.equal(ambiguous.length, 1);
	const { startCopilotRun } = await import("#/agents/workspace/runs");
	const userId = await appendCopilotMessage(actor, sessionId, {
		role: "user",
		text: turnText,
	});
	const { anchorSources } = await import("#/capabilities/workspace/proposals");
	const anchored = anchorSources(result.proposal, userId);
	assert.ok(anchored);
	const { sources } = anchored;
	assert.equal(Object.keys(sources ?? {}).length, 12);
	assert.equal(sources?.r12?.start, turnText.lastIndexOf("合成同名"));
	const { read, request } = await proposal(
		operations,
		ambiguous,
		sources,
		anchored,
	);
	const first = await request(
		operations.map((_, i) => `r${i + 1}`),
		operations,
	);
	await commitCopilotProposal(actor, first);
	await commitCopilotProposal(actor, first);
	const partial = await read();
	assert.equal(partial.completed?.length, 11);
	const unrelated = await proposal([
		{ kind: "create_list", name: "合成另一件事", brief: "" },
	]);
	for (let i = 0; i < 14; i++)
		await appendCopilotMessage(actor, sessionId, {
			role: i % 2 === 0 ? "user" : "assistant",
			text: `另一个话题 ${i}`,
		});
	const history = async () =>
		(await loadCopilotSession(actor, sessionId))?.messages ?? [];
	const continueAt = async (messageId: number, edit: boolean) => {
		const text = edit
			? "最后一位是当前这位，下次跟进改到月底"
			: "继续处理剩下的";
		const messages = resumeConversation(await history(), text);
		const index = messages.findIndex(
			(m) => m.proposal?.messageId === messageId,
		);
		assert.ok(index >= 0);
		const calls: string[] = [];
		const release = answerCopilotStep((step) => {
			calls.push(step.assistants.join("\n"));
			if (step.replies.length) return "请核对剩下的一项。";
			const personId = step.users
				.at(-1)
				?.match(/"personId":"(\[\[P\d+\]\])"/)?.[1];
			return [
				[
					"propose_operations",
					{
						resume: index + 1,
						rows: edit
							? [
									{
										key: "r12",
										personId,
										set: { nextFollowUp: "2026-12-30" },
									},
								]
							: [],
					},
				],
			];
		});
		try {
			const turn = await startCopilotRun(
				actor,
				{
					sessionId,
					messages,
					today: "2026-12-16",
					context: { page: "person", personId: "PA2" },
				},
				text,
			);
			await turn.done;
		} finally {
			release();
		}
		assert.ok(
			calls[0]?.includes(`"messageId":${index + 1},"rows":[{"key":"r12"`),
		);
		const entries = await history();
		assert.equal(entries.find((m) => m.id === messageId)?.proposal, null);
		const last = entries.at(-1);
		assert.ok(last?.proposal);
		assert.equal(last.proposal.originId, first.messageId);
		assert.equal(last.proposal.completed?.length, 11);
		assert.equal(last.proposal.sources?.r12?.messageId, userId);
		return last;
	};
	const current = resumeConversation(await history(), "继续处理剩下的").find(
		(m) => m.proposal?.messageId === first.messageId,
	)?.proposal;
	assert.equal(current?.completed?.length, 11);
	assert.equal(current?.operations.length, 0);
	assert.equal(current?.ambiguous?.length, 1);
	const pick = partial.ambiguous[0];
	assert.ok(pick);
	const oldRequest = await request(["r12"], [bindPerson(pick.draft, "PA2")]);
	const moved = await continueAt(first.messageId, false);
	await assert.rejects(commitCopilotProposal(actor, oldRequest), /操作不存在/);
	const edited = await continueAt(moved.id, true);
	assert.ok(edited.proposal);
	const remaining = remainingProposal(edited.proposal).operations;
	assert.deepEqual(remainingProposalKeys(edited.proposal), ["r12"]);
	assert.equal(remaining.length, 1);
	const lastOp = remaining[0];
	assert.ok(lastOp?.kind === "record_touch");
	assert.equal(lastOp.touch.notes, "已聊第12个岗位");
	assert.equal(lastOp.touch.nextFollowUp, "2026-12-30");
	const newRequest = {
		...(await request(["r12"], remaining, edited.proposal.revision)),
		messageId: edited.id,
	};
	await assert.rejects(
		commitCopilotProposal(actor, { ...newRequest, messageId: moved.id }),
		/操作不存在/,
	);
	await assert.rejects(
		commitCopilotProposal(actor, {
			...newRequest,
			batch: { ...newRequest.batch, id: first.batch.id },
		}),
		/已经执行/,
	);
	const [again, accepted] = await Promise.all([
		commitCopilotProposal(actor, newRequest),
		commitCopilotProposal(actor, newRequest),
	]);
	assert.deepEqual(
		JSON.parse(JSON.stringify(again)),
		JSON.parse(JSON.stringify(accepted)),
	);
	assert.equal((await history()).at(-1)?.proposal?.committed?.applied, 12);
	assert.equal((await unrelated.read()).operations.length, 1);
	const { rows } = await pool.query<{ person_id: string; notes: string }>(
		"select person_id,notes from person_touch where notes like '已聊第%个岗位'",
	);
	assert.equal(rows.length, 12);
	for (const [i, person] of [
		...names.map((_, i) => `TWELVE-${i}`),
		"PA2",
	].entries()) {
		assert.equal(
			rows.find((r) => r.person_id === person)?.notes,
			`已聊第${i + 1}个岗位`,
		);
	}
});

test("修改保留原待办的追加内容，不能更换旧记录主体、重复使用行号或隐式清空", () => {
	const op: WorkspaceOp = {
		kind: "revise_touch",
		touchId: 1,
		touch: { appendNotes: "原待办" },
	};
	const previous = {
		keys: ["op-4"],
		operations: [op],
		ambiguous: [],
		previews: [],
		digest: null,
	};
	const set = { nextFollowUp: "2026-12-30" };
	const next = editRows(previous, [{ key: "op-4", set }]);
	assert.deepEqual(next.operations, [
		{ ...op, touch: { ...op.touch, ...set } },
	]);
	assert.throws(() => editRows(previous, [{ key: "op-4", personId: "PA2" }]));
	assert.throws(() =>
		editRows(previous, [{ key: "op-4", op: { ...op, touchId: 2 } }]),
	);
	assert.throws(() =>
		editRows(previous, [
			{ key: "op-4", set },
			{ key: "op-4", set },
		]),
	);
	assert.throws(() => editRows(previous, [{ key: "op-0", set }]));
	assert.equal(
		proposeSchemaFor(actor)?.safeParse({
			rows: [{ key: "op-4", set: { nextFollowUp: null } }],
		}).success,
		false,
	);
});

test("本地扩选核对权限，首项确认后同组其余操作不能换人", async () => {
	const item = { ...same("g"), candidates: [], truncated: true };
	const { read, request } = await proposal([], [item, item]);
	const extra = bindPerson(item.draft, "PA3");
	const first = await request(["pick-0"], [extra]);
	const select = (personId: string, key = "pick-0") =>
		selectCopilotPerson(actor, {
			sessionId,
			messageId: first.messageId,
			key,
			personId,
		});
	await assert.rejects(select("ABSENT"), /不可见/);
	await assert.rejects(commitCopilotProposal(actor, first), /不一致/);
	await select("PA1");
	await assert.rejects(commitCopilotProposal(actor, first), /不一致/);
	await select("PA3");
	assert.deepEqual(remainingProposal(await read()).operations, [extra, extra]);
	await assert.rejects(commitCopilotProposal(actor, first), /已变化/);
	await commitCopilotProposal(actor, await request(["pick-0"], [extra]));
	const next = await read();
	assert.deepEqual(remainingProposal(next).operations, [extra]);
	assert.equal(proposalRows(next)[1]?.item?.candidates[0]?.name, "合成同名");
	await assert.rejects(select("PA1", "pick-1"), /不一致/);
	const swap = await request(["pick-1"], [bindPerson(item.draft, "PA1")]);
	await assert.rejects(commitCopilotProposal(actor, swap), /不一致/);
	await commitCopilotProposal(actor, await request(["pick-1"], [extra]));
	assert.equal((await read()).committed?.applied, 2);
});

test("单行选择会保存到私有提议，不必先执行", async () => {
	const item = { ...same("g"), groupKey: undefined };
	const { read, request } = await proposal([], [item]);
	const op = bindPerson(item.draft, "PA3");
	const { messageId } = await request(["pick-0"], [op]);
	await selectCopilotPerson(actor, {
		sessionId,
		messageId,
		key: "pick-0",
		personId: "PA3",
	});
	const saved = await read();
	assert.equal(saved.completed, undefined);
	assert.deepEqual(remainingProposal(saved).operations, [op]);
	assert.equal(saved.digest, null);
});

test("部分失权只隐藏相关行，原行号可续办，预检旧文字和不可见回执不再呈现", async () => {
	const outside = "另一合成集团";
	await pool.query(
		"insert into account_scope(user_id,org_path) values($1,$2)",
		[id, outside],
	);
	await addExternalCandidate({
		personId: "HIDDEN-X",
		name: "撤权合成甲",
		range: { visibility: "org", orgPath: outside },
		addedBy: id,
	});
	const ops = ["HIDDEN-X", "PA1", "PA2"].map(
		(personId, i): WorkspaceOp => ({
			kind: "record_touch",
			personId,
			touch: { touched: null, notes: i === 0 ? "撤权纪要" : `其他纪要${i}` },
		}),
	);
	const card = await proposal(ops, [], {
		"op-0": { messageId: 991, start: 0, end: 2 },
		"op-2": { messageId: 992, start: 0, end: 2 },
	});
	const first = await card.request(["op-0", "op-1"], ops.slice(0, 2));
	await commitCopilotProposal(actor, first);
	await pool.query(
		`update copilot_message set proposal=jsonb_set(proposal, '{previews,2,warning}', '"撤权合成甲的预警"') where id=$1`,
		[card.messageId],
	);
	await pool.query(
		"delete from account_scope where user_id=$1 and org_path=$2",
		[id, outside],
	);
	const open = await card.read();
	assert.doesNotMatch(JSON.stringify(open), /HIDDEN-X|撤权|op-0|991/);
	assert.deepEqual(open.keys, ["op-1", "op-2"]);
	assert.equal(open.digest, null);
	assert.equal(open.completed?.length, 1);
	assert.deepEqual(remainingProposalKeys(open), ["op-2"]);
	assert.deepEqual(Object.keys(open.sources ?? {}), ["op-2"]);
	await assert.rejects(commitCopilotProposal(actor, first), /不可见/);
	await commitCopilotProposal(
		actor,
		await card.request(["op-2"], ops.slice(2)),
	);
	const done = await card.read();
	assert.doesNotMatch(JSON.stringify(done), /HIDDEN-X|撤权|op-0|991/);
	assert.equal(done.committed?.applied, 2);
	assert.equal(done.receipts?.length, 2);
	await pool.query(
		"insert into account_scope(user_id,org_path) values($1,$2)",
		[id, outside],
	);
	assert.equal((await card.read()).committed?.applied, 3);
});

test("旧版全量修改单独停用，其他行能照常确认", async () => {
	const res = await pool.query<{ id: string }>(
		"select id from person_touch where author_id=$1 and person_id='PA1' limit 1",
		[id],
	);
	const touchId = Number(res.rows[0]?.id);
	assert.ok(touchId);
	const stale: WorkspaceOp = {
		kind: "revise_touch",
		touchId,
		touch: { touched: null, notes: "", nextFollowUp: "2026-12-30" },
	};
	const ready: WorkspaceOp = {
		kind: "create_list",
		name: "继续另一行合成清单",
		brief: "",
	};
	const plan = await planCommands(actor, "ui", [stale, ready]);
	const messageId = await appendCopilotMessage(actor, sessionId, {
		role: "assistant",
		text: "旧版提议",
		proposal: {
			operations: [stale, ready],
			previews: plan.items,
			ambiguous: [],
			digest: plan.digest,
		},
	});
	const card = (await loadCopilotSession(actor, sessionId))?.messages.at(
		-1,
	)?.proposal;
	assert.ok(card);
	assert.equal(card.previews[0]?.status, "blocked");
	assert.equal(card.previews[1]?.status, "ready");
	assert.deepEqual(remainingProposalKeys(card), ["op-1"]);
	const done = await commitCopilotProposal(actor, {
		sessionId,
		messageId,
		revision: 0,
		operations: [ready],
		batch: { id: crypto.randomUUID(), keys: ["op-1"] },
		digest: (await planCommands(actor, "ui", [ready])).digest,
	});
	assert.ok(done.status === "committed");
	assert.equal(done.result.applied, 1);
});

test("同一处原话派生的待选行共同换人，不允许同次选成两个人", () => {
	const item = same("g");
	const previous = {
		operations: [],
		ambiguous: [item, { ...item }],
		previews: [],
		digest: null,
	};
	const next = editRows(previous, [{ key: "pick-0", personId: "PA2" }]);
	const op = bindPerson(item.draft, "PA2");
	assert.deepEqual(
		proposalRows(next).map((r) => r.op),
		[op, op],
	);
	assert.throws(() =>
		editRows(next, [
			{ key: "pick-0", personId: "PA1" },
			{ key: "pick-1", personId: "PA2" },
		]),
	);
});

test("同一批次里十二人都要消歧也能保留，整批仍遵守统一上限", () => {
	const propose = proposeSchemaFor(actor);
	const batch = (size: number) => ({
		rows: Array.from({ length: size }, (_, i) => ({
			ref: `[[M${i + 1}]]`,
			draft: same("g").draft,
			reason: "同名",
		})),
	});
	assert.ok(propose?.safeParse(batch(12)).success);
	assert.equal(propose?.safeParse(batch(51)).success, false);
});

test("同一轮换人、清空跟进、移除并新增，分次调用在同一张草稿上累积，手改号码不外发", async () => {
	const { resumeConversation } = await import("#/agents/workspace/copilot");
	const { startCopilotRun } = await import("#/agents/workspace/runs");
	const record = (personId: string, notes: string): WorkspaceOp => ({
		kind: "record_touch",
		personId,
		touch: { touched: null, notes, nextFollowUp: "2027-01-05" },
	});
	const original = [
		record("PA1", "已聊"),
		record("PA2", "认错了"),
		record("PA3", "不用登记"),
	];
	const { messageId, read, request } = await proposal(original);
	const stale = await request(["op-0"], [original[0] as WorkspaceOp]);
	const notes = "手动保留\n13800001111";
	const base = { sessionId, messageId, revision: 0 };
	const updated = await editCopilotDraft(actor, {
		...base,
		change: { key: "op-0", op: record("PA1", notes) },
	});
	assert.equal(updated?.revision, 1);
	assert.deepEqual((await read()).operations[0], record("PA1", notes));
	await assert.rejects(
		editCopilotDraft(actor, { ...base, change: { key: "op-0", remove: true } }),
		/已变化/,
	);
	await assert.rejects(
		commitCopilotProposal(actor, { ...stale, revision: 0 }),
		/不一致|已变化/,
	);
	await assert.rejects(
		editCopilotDraft(actor, {
			...base,
			revision: 1,
			change: { key: "op-0", personId: "PA2" },
		}),
		/联系方式/,
	);
	const text =
		"第一位下次先不定，第二位是当前这位，第三条不用记了。另外给当前这位加一条昨天的联系。";
	const messages = resumeConversation(
		(await loadCopilotSession(actor, sessionId))?.messages ?? [],
		text,
	);
	const resume =
		messages.findIndex((m) => m.proposal?.messageId === messageId) + 1;
	assert.ok(resume);
	const sent: string[] = [];
	const stop = answerCopilotStep((t) => {
		sent.push(t.body);
		const personId = t.users.at(-1)?.match(/"personId":"(\[\[P\d+\]\])"/)?.[1];
		if (!t.replies.length)
			return [
				[
					"propose_operations",
					{
						resume,
						rows: [
							{
								key: "op-0",
								clear: ["nextFollowUp"],
								set: { appendNotes: "愿意继续聊" },
							},
							{ key: "op-1", personId, set: { nextFollowUp: "2027-01-07" } },
							{ key: "op-2", remove: true },
							{
								op: {
									kind: "record_touch",
									personId,
									touch: { notes: "昨天的沟通" },
								},
							},
						],
					},
				],
				[
					"propose_operations",
					{ resume, rows: [{ key: "r1", set: { intent: "开放可聊" } }] },
				],
			];
		return "请核对变更。";
	});
	try {
		const run = await startCopilotRun(
			actor,
			{
				sessionId,
				messages,
				context: { page: "person", personId: "PA3" },
				today: "2026-12-16",
			},
			text,
		);
		await run.done;
	} finally {
		stop();
	}
	assert.equal(sent.length, 2);
	for (const body of sent) assert.doesNotMatch(body, /13800001111|PA[123]/);
	const history = (await loadCopilotSession(actor, sessionId))?.messages;
	assert.equal(history?.find((m) => m.id === messageId)?.proposal, null);
	const after = history?.at(-1)?.proposal;
	assert.ok(after);
	assert.deepEqual(after.keys, ["op-0", "op-1", "r1"]);
	assert.deepEqual(after.operations, [
		{
			kind: "record_touch",
			personId: "PA1",
			touch: {
				touched: null,
				nextFollowUp: null,
				notes: `${notes}\n愿意继续聊`,
			},
		},
		{
			kind: "record_touch",
			personId: "PA3",
			touch: { touched: null, nextFollowUp: "2027-01-07", notes: "认错了" },
		},
		{
			kind: "record_touch",
			personId: "PA3",
			touch: { touched: null, notes: "昨天的沟通", intent: "开放可聊" },
		},
	]);
	await assert.rejects(commitCopilotProposal(actor, stale), /操作不存在/);
	assert.equal(
		(
			await pool.query(
				"select count(*) as n from person_touch where notes like '手动保留%'",
			)
		).rows[0].n,
		"0",
	);
});

test("移走最后的待办只留下已办回执，空草稿不再出现", async () => {
	const a: WorkspaceOp = { kind: "create_list", name: "合成留存", brief: "" };
	const b: WorkspaceOp = { kind: "create_list", name: "合成撤回", brief: "" };
	const batch = await proposal([a, b]);
	await commitCopilotProposal(actor, await batch.request(["op-0"], [a]));
	const updated = await editCopilotDraft(actor, {
		sessionId,
		messageId: batch.messageId,
		revision: 1,
		change: { key: "op-1", remove: true },
	});
	assert.deepEqual(updated?.committedOps, [a]);
	assert.equal(updated?.receipts?.length, 1);
	assert.deepEqual(remainingProposalKeys(await batch.read()), []);
	const { messageId } = await proposal([b]);
	const empty = await editCopilotDraft(actor, {
		sessionId,
		messageId,
		revision: 0,
		change: { key: "op-0", remove: true },
	});
	assert.equal(empty, null);
});

test("待选行可以先改内容，选人、移除和补录不改变其余行的顺序", () => {
	const item = same("待选");
	const op = bindPerson(item.draft, "PA1");
	const first = editRows(
		{ operations: [], ambiguous: [], previews: [], digest: null },
		[{ item }, { op }, { item: { ...item, groupKey: "另一个" } }],
	);
	const changed = editRows(first, [
		{ key: "r1", set: { nextFollowUp: "2027-01-06" } },
		{ key: "r2", remove: true },
		{ op },
	]);
	assert.deepEqual(
		proposalRows(changed).map((r) => r.key),
		["r1", "r3", "r4"],
	);
	const chosen = editRows(changed, [{ key: "r1", personId: "PA2" }]);
	const row = proposalRows(chosen)[0];
	assert.ok(row?.op?.kind === "record_touch");
	assert.equal(row.op.touch.nextFollowUp, "2027-01-06");
	assert.equal(row.op.personId, "PA2");
	assert.equal(row.op.touch.notes, touch.notes);
	assert.equal(proposalRows(chosen)[1]?.op, undefined);
});

test("旧提议混有整段改写 revise_touch 时，同卡其他合法行仍可编辑、选人与移除", async () => {
	const res = await pool.query<{ id: string }>(
		"select id from person_touch where author_id=$1 and person_id='PA1' limit 1",
		[id],
	);
	const touchId = Number(res.rows[0]?.id);
	assert.ok(touchId);
	const stale: WorkspaceOp = {
		kind: "revise_touch",
		touchId,
		touch: { touched: null, notes: "旧版整段覆盖", nextFollowUp: "2026-12-30" },
	};
	const valid: WorkspaceOp = {
		kind: "record_touch",
		personId: "PA2",
		touch: { touched: null, notes: "同卡正常联系" },
	};
	const ambiguous = same("旧卡同行");
	const plan = await planCommands(actor, "ui", [stale, valid]);
	const messageId = await appendCopilotMessage(actor, sessionId, {
		role: "assistant",
		text: "含过时修订的旧卡",
		proposal: {
			operations: [stale, valid],
			previews: plan.items,
			ambiguous: [ambiguous],
			digest: null,
		},
	});
	const edited = await editCopilotDraft(actor, {
		sessionId,
		messageId,
		revision: 0,
		change: {
			key: "op-1",
			op: {
				...valid,
				touch: { touched: null, notes: "编辑后的备注" },
			},
		},
	});
	assert.equal(edited?.revision, 1);
	const picked = await editCopilotDraft(actor, {
		sessionId,
		messageId,
		revision: 1,
		change: { key: "pick-0", personId: "PA3" },
	});
	assert.equal(picked?.revision, 2);
	assert.equal(picked?.ambiguous[0]?.selectedPersonId, "PA3");
	const removed = await editCopilotDraft(actor, {
		sessionId,
		messageId,
		revision: 2,
		change: { key: "op-1", remove: true },
	});
	assert.equal(removed?.revision, 3);
	assert.equal(removed?.operations.length, 1);
});

test("全失败批次不递增草稿 revision，断线重发同一幂等键稳定返回原失败回执", async () => {
	const { changeList } = await import("./seed-helpers");
	const { list: emptyList } = await changeList(id, {
		kind: "create_list",
		name: "全失败重放测试清单",
		brief: "",
	});
	const failing: WorkspaceOp = {
		kind: "list_remove_member",
		listId: emptyList,
		personId: "PA1",
	};
	const batch = await proposal([failing]);
	const req = await batch.request(["op-0"], [failing]);
	const first = await commitCopilotProposal(actor, req);
	assert.equal(first.status, "committed");
	assert.equal(first.result.applied, 0);
	assert.equal(first.result.skipped, 0);
	assert.equal(first.result.failed, 1);
	const afterFirst = await batch.read();
	assert.equal(afterFirst.revision ?? 0, 0, "全失败批次不空递增 revision");
	const replayed = await commitCopilotProposal(actor, req);
	assert.deepEqual(replayed, first, "同幂等键断线重发命中回放而非 staleDraft");
	const removed = await editCopilotDraft(actor, {
		sessionId,
		messageId: batch.messageId,
		revision: 0,
		change: { key: "op-0", remove: true },
	});
	assert.equal(removed, null);
});
