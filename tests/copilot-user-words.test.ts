import assert from "node:assert/strict";
import { after, test } from "node:test";
import { PUBLIC_RANGE } from "#/kernel/visibility";
import {
	account,
	addExternalCandidate,
	answerChat,
	answerCopilotStep,
	type CopilotTurn,
	ORG,
	setup,
} from "./fixture";

const stop = await setup();
after(stop);
const { actorOf } = await import("#/platform/auth/access");
const { runCopilotTurn } = await import("#/agents/workspace/copilot");
const { TurnCodec } = await import("#/agents/workspace/codec");
const { assistTouch } = await import("#/agents/workspace/touch-draft");
const { lookupCandidates } = await import("#/capabilities/people/queries");
const { setPiiDetectorForTests } = await import("#/platform/ai/pii-guard");

const actor = actorOf(
	{
		id: await account("words_owner", [ORG]),
		name: "合成查看者",
		username: "hr",
		role: null,
		poolAccess: "operate",
	},
	{ kind: "session" },
);
const personId = "SYNTHETIC-WORDS";
await addExternalCandidate({
	personId,
	name: "谭合成",
	range: PUBLIC_RANGE,
	addedBy: actor.id,
	title: "支付研发",
	company: "小米科技",
});
const restore = setPiiDetectorForTests(async (texts) =>
	texts.map((text) =>
		[...text.matchAll(/小米|李宁|谭合成|合成同事/g)].map((m) => ({
			start: m.index,
			end: m.index + m[0].length,
			kind: "person",
		})),
	),
);
after(restore);

test("拟联系草稿时保留原话中的业务词，遮蔽符号被拒后重答仍看不到原文", async () => {
	const input = {
		person: personId,
		today: "2026-12-16",
		text: "谭合成手上有小米和李宁的 offer，手机 １３８００００００００。",
	};
	const drafts: string[] = [];
	const finish = answerChat((_system, _prompt, request) => {
		drafts.push(JSON.stringify(request));
		return {
			touched: input.today,
			intent: null,
			nextFollowUp: null,
			notes:
				drafts.length === 1
					? "手上有***的 offer"
					: "手上有[[M1]]和[[M2]]的 offer",
		};
	});
	try {
		const draft = await assistTouch(actor, input);
		assert.equal(draft.notes, "手上有小米和李宁的 offer");
		assert.equal(drafts.length, 2);
		for (const body of drafts) {
			assert.match(body, /\[\[M1\]\].*\[\[M2\]\]/);
			assert.doesNotMatch(
				body,
				/谭合成|小米|李宁|１３８００００００００|13800000000|SYNTHETIC-WORDS/,
			);
		}
	} finally {
		finish();
	}
});

test("拟联系草稿同时遮蔽操作人姓名、账号名与编号", async () => {
	const opActor = actorOf(
		{
			id: actor.id,
			name: "操作人合成名",
			username: "op.synth",
			role: null,
			poolAccess: "operate",
		},
		{ kind: "session" },
	);
	const input = {
		person: personId,
		today: "2026-12-16",
		text: `操作人合成名（op.synth / ${opActor.id}）约定下周跟进`,
	};
	const sent: string[] = [];
	const finish = answerChat((_system, prompt, request) => {
		sent.push(prompt, JSON.stringify(request));
		return {
			touched: input.today,
			intent: null,
			nextFollowUp: null,
			notes: "约定下周跟进",
		};
	});
	try {
		const draft = await assistTouch(opActor, input);
		assert.equal(draft.notes, "约定下周跟进");
		assert.ok(sent.length >= 2);
		for (const body of sent) {
			assert.ok(!body.includes("操作人合成名"));
			assert.ok(!body.includes("op.synth"));
			assert.ok(!body.includes(opActor.id));
		}
	} finally {
		finish();
	}
});

test("多人提议只在应用内复原业务词，资料、人名、工号和联系方式不能写进备注", async () => {
	const codec = new TurnCodec(actor);
	const { messages } = await codec.conversation(
		[
			{
				role: "user",
				text: "谭合成考虑小米的 offer，介绍人合成同事，工号：Z123，证件号：S123，手机 １３８００００００００",
			},
		],
		{ page: "person", personId },
	);
	assert.doesNotMatch(
		messages[0]?.text ?? "",
		/谭合成|小米|合成同事|Z123|S123|13800000000/,
	);
	const authorized = await codec.output("get_person_profile", {
		personId,
		role: "小米科技 · 支付研发",
		description: "也在李宁待过",
		owner: { id: "synthetic-owner", name: "合成同事" },
	});
	assert.deepEqual(authorized, {
		personId: "[[P1]]",
		role: "[[M2]]科技 · 支付研发",
		description: "也在***待过",
		owner: { name: "[[U1]]" },
	});
	const decoded = await codec.decode("propose_operations", {
		rows: [
			{
				op: {
					kind: "record_touch",
					personId: "[[P1]]",
					touch: { notes: "考虑[[M2]]的 offer" },
				},
			},
			{ key: "op-1", set: { appendNotes: "[[M2]]的 offer" } },
		],
	});
	assert.deepEqual(decoded, {
		rows: [
			{
				op: {
					kind: "record_touch",
					personId,
					touch: { notes: "考虑小米的 offer" },
				},
			},
			{ key: "op-1", set: { appendNotes: "小米的 offer" } },
		],
	});
	const projected = await codec.output("propose_operations", decoded);
	assert.doesNotMatch(
		JSON.stringify(projected),
		/谭合成|小米|合成同事|Z123|S123|13800000000/,
	);
	assert.match(JSON.stringify(projected), /考虑\[\[M2\]\]的 offer/);
	for (const notes of [
		"[[M1]]",
		"[[M3]]",
		"[[M4]]",
		"[[M5]]",
		"[[C1]]",
		"[[P1]]",
		"[[U1]]",
		"***",
		"（已隐藏）",
		"［［Ｍ２］］",
		"13800000000",
		"工号：Z123",
		"证件号：S123",
		"小米",
	]) {
		await assert.rejects(
			codec.decode("propose_operations", {
				rows: [{ op: { touch: { notes } } }],
			}),
			/请/,
			notes,
		);
	}
	const query = "找在[[M2]]做过产品的人";
	assert.deepEqual(await codec.decode("ask_search", { query }), { query });
	assert.deepEqual([...codec.searchBindings(query)], [["[[M2]]", "小米"]]);
	for (const invalid of [
		"[[M4]]",
		"[[C1]]",
		"[[U1]]",
		"[[P1]]",
		"[[M999]]",
		"小米",
		"13800000000",
	]) {
		await assert.rejects(codec.decode("ask_search", { query: invalid }));
	}
});

test("称谓只扩展查找，候选人按每处提及独立列出，同姓同事不关联", async () => {
	const codec = new TurnCodec(actor);
	const { context, messages } = await codec.conversation(
		[{ role: "user", text: "谭总，谭总，付总和贺工" }],
		{ page: "other" },
	);
	assert.equal(messages[0]?.text, "[[M1]],[[M2]],[[M3]]和[[M4]]");
	assert.deepEqual(context.sameSpelling, [["[[M1]]", "[[M2]]"]]);
	assert.ok(!("hints" in context));
	const found = await lookupCandidates(actor, "谭总 支付");
	assert.equal(found.people[0]?.personId, personId);
	const result = { ...found, hasMore: true };
	codec.recordCandidates({ q: "[[M1]]" }, result);
	await codec.output("find_people", result);
	assert.deepEqual(codec.candidatesFor("[[M1]]"), {
		candidates: found.people,
		truncated: true,
	});
	assert.deepEqual(codec.candidatesFor("[[M2]]"), { candidates: [] });
	const assigned = await codec.output("list_assignees", {
		people: [{ id: "synthetic-account", name: "谭合成" }],
	});
	assert.deepEqual(assigned, {
		people: [{ userId: "[[U1]]", name: "[[U1]]", mentions: [] }],
	});
});

test("查人返回的公司复用用户说过的词，模型全程只收引用，回复与草稿保留公司原名", async () => {
	const turns: CopilotTurn[] = [];
	const finish = answerCopilotStep((turn) => {
		turns.push(turn);
		if (!turn.replies.length)
			return [["find_people", { q: "[[M1]]", company: "[[M2]]" }]];
		if (turn.replies.length === 1)
			return [
				[
					"propose_operations",
					{
						rows: [
							{
								ref: "[[M1]]",
								op: {
									kind: "record_touch",
									personId: "[[P1]]",
									touch: { notes: "在[[M2]]做支付研发" },
								},
							},
						],
					},
				],
			];
		return "已整理[[P1]]在[[M2]]科技的沟通。";
	});
	try {
		const answer = await runCopilotTurn(actor, {
			context: { page: "other" },
			today: "2026-12-16",
			messages: [
				{ role: "user", text: "记录谭合成的沟通，他在小米做支付研发。" },
			],
		});
		assert.equal(turns.length, 3);
		for (const turn of turns)
			assert.doesNotMatch(turn.body, /谭合成|小米|SYNTHETIC-WORDS/);
		assert.match(JSON.stringify(turns[1]?.replies), /\[\[M2\]\]科技/);
		assert.equal(answer.reply, "已整理谭合成在小米科技的沟通。");
		assert.partialDeepStrictEqual(answer.proposal?.operations, [
			{ personId, touch: { notes: "在小米做支付研发" } },
		]);
	} finally {
		finish();
	}
});

test("查人后本地识别中断就停发，恢复后重试与后续步骤始终使用同一份遮蔽原话", async () => {
	const { startCopilotRun } = await import("#/agents/workspace/runs");
	const { loadCopilotSession } = await import(
		"#/capabilities/workspace/sessions"
	);
	const text = "查一下谭合成在小米的经历，电话 13800001111";
	const input = {
		messages: [{ role: "user" as const, text }],
		today: "2026-12-16",
		context: { page: "other" as const },
	};
	const sent: CopilotTurn[] = [];
	let restart: (() => void) | undefined;
	const stop = answerCopilotStep((turn) => {
		sent.push(turn);
		if (sent.length === 1)
			restart = setPiiDetectorForTests(async () => {
				throw new Error("合成识别中断");
			});
		return turn.replies.length
			? "已找到[[P1]]。"
			: [["find_people", { q: "[[M1]]", company: "[[M2]]" }]];
	});
	try {
		const run = await startCopilotRun(actor, input, text);
		await run.done;
		const last = (await loadCopilotSession(actor, run.session.id))?.messages.at(
			-1,
		);
		assert.equal(last?.status, "failed");
		assert.equal(sent.length, 1);
		restart?.();
		restart = undefined;
		for (let i = 0; i < 3; ++i) {
			const reply = await runCopilotTurn(actor, input);
			assert.equal(reply.refs?.[0]?.personId, personId);
		}
		assert.equal(sent.length, 7);
		for (const step of sent) {
			assert.equal(step.users.at(-1), sent[0]?.users.at(-1));
			assert.doesNotMatch(step.body, /谭合成|小米|13800001111|SYNTHETIC-WORDS/);
		}
	} finally {
		restart?.();
		stop();
	}
});

test("只读权限下 list_candidates 可按同事引用筛选，写操作仍须可转交同事", async () => {
	const reader = actorOf(
		{
			id: await account("words_pool_reader", [ORG]),
			name: "只读合成查看者",
			username: "pool.reader",
			role: null,
			poolAccess: "read",
		},
		{ kind: "session" },
	);
	const codec = new TurnCodec(reader);
	await codec.conversation([{ role: "user", text: "看合成跟进人的候选人" }], {
		page: "other",
	});
	const projected = await codec.output("list_candidates", {
		candidates: [{ personId, ownerName: "合成跟进人", ownerId: "peer-1" }],
	});
	const token = JSON.stringify(projected).match(/\[\[U\d+\]\]/)?.[0];
	assert.ok(token, "list_candidates 应为同事签发引用");
	const decoded = await codec.decode("list_candidates", { owner: token });
	assert.equal(decoded.owner, "peer-1");
	await assert.rejects(
		codec.decode("propose_operations", {
			rows: [{ op: { kind: "set_owner", toUserId: token } }],
		}),
		/可转交的同事/,
	);
});

test("find_people 参数含前后空白时仍记录候选集供同名提议使用", async () => {
	const touch = { touched: "2026-12-16", intent: null, notes: "沟通" };
	const finish = answerCopilotStep((turn) => {
		if (!turn.replies.length) return [["find_people", { q: " [[M1]] " }]];
		if (turn.replies.length === 1)
			return [
				[
					"propose_operations",
					{
						rows: [
							{
								ref: "[[M1]]",
								reason: "需要确认人选",
								draft: { kind: "record_touch", touch },
							},
						],
					},
				],
			];
		return "请确认候选人。";
	});
	try {
		const answer = await runCopilotTurn(actor, {
			context: { page: "other" },
			today: "2026-12-16",
			messages: [{ role: "user", text: "记录谭合成的沟通" }],
		});
		assert.deepEqual(
			answer.proposal?.ambiguous[0]?.candidates.map((c) => c.personId),
			[personId],
		);
	} finally {
		finish();
	}
});
