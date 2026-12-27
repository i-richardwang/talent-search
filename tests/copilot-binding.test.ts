import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { DraftCondition } from "#/kernel/search/query";
import { PUBLIC_RANGE } from "#/kernel/visibility";
import type { CopilotStreamEvent } from "#/kernel/workspace-ops";
import {
	account,
	addEmployee,
	addExternalCandidate,
	answerCopilotStep,
	answering,
	type CopilotTurn,
	exploreAndCapture,
	ORG,
	seed,
	setup,
} from "./fixture";

const stop = await setup();
after(stop);
const {
	loadThread,
	createTurn,
	protectedSearchTerms,
	failCompile,
	restartTurn,
} = await import("#/capabilities/search/turn-store");
const { launchCompile } = await import("#/agents/search/runner");
const { SearchTerms } = await import("#/capabilities/search/terms");
const { rubricVersion } = await import("#/capabilities/search/verdict");
const { UI_ORIGIN } = await import("#/kernel/audit");
const { actorOf } = await import("#/platform/auth/access");
const { TurnCodec } = await import("#/agents/workspace/codec");
const { runCopilotTurn } = await import("#/agents/workspace/copilot");
const { lookupCandidates } = await import("#/capabilities/people/queries");
const { setPiiDetectorForTests } = await import("#/platform/ai/pii-guard");

const actor = actorOf(
	{
		id: await account("local-binder", [ORG]),
		username: "hr",
		name: "管理员",
		role: null,
		poolAccess: "operate",
	},
	{ kind: "session" },
);
const page = { page: "other" } as const;

test("原话的通配符与正则字符只作字面值，未签发的引用不能当检索词", () => {
	const terms = new SearchTerms(["A+B_100%", "A+B"]);
	const draft: DraftCondition = {
		from: "experience",
		mode: "must",
		label: "在[[M1]]",
		predicate: { kind: "like", col: "company", pattern: "%[[M1]]%" },
		seek: { patterns: ["[[M1]]"] },
	};
	const bound = terms.bind(draft);
	assert.deepEqual(bound.predicate, {
		kind: "like",
		col: "company",
		pattern: "%A+B\\_100\\%%",
	});
	assert.deepEqual(bound.seek?.patterns, ["A\\+B_100%"]);
	assert.deepEqual(terms.map(bound), draft);
	assert.throws(() => terms.bind({ ...bound, label: "[[M3]]" }), /原话引用/);
});

test("英文受保护词按大小写无关映射回原引用，空词集退化为恒等函数", () => {
	const terms = new SearchTerms(["Acme"]);
	assert.equal(
		terms.hide("曾在 acme 与 ACME 任职"),
		"曾在 [[M1]] 与 [[M1]] 任职",
	);
	assert.equal(terms.redact("曾在 acme 与 ACME 任职"), "曾在 *** 与 *** 任职");
	assert.deepEqual(
		terms.bind({
			from: "experience",
			mode: "must",
			label: "在[[M1]]",
			predicate: { kind: "compare", col: "company", op: "=", value: "[[M1]]" },
		}),
		{
			from: "experience",
			mode: "must",
			label: "在Acme",
			predicate: { kind: "compare", col: "company", op: "=", value: "Acme" },
		},
	);

	for (const empty of [new SearchTerms([]), new SearchTerms([""])]) {
		assert.equal(empty.hide("原样保留 Acme"), "原样保留 Acme");
		assert.equal(empty.redact("原样保留 Acme"), "原样保留 Acme");
	}
});

test("公司被误遮时用本地参数约束同一段经历，正式名单支持继续搜索，历史、试跑与核验不暴露原词", async () => {
	await seed([
		{
			personId: "SYNTHETIC-BINDING",
			name: "合成人甲",
			segments: [
				{
					kind: "external",
					months: 12,
					company: "合成小米",
					title: "前端工程师",
					extracted: { skills: ["微信小程序"] },
				},
			],
		},
		{
			personId: "SYNTHETIC-SECOND",
			name: "合成人乙",
			segments: [
				{
					kind: "external",
					months: 12,
					company: "合成李宁",
					title: "基金经理",
					extracted: { skills: ["HRBP"] },
				},
			],
		},
		{
			personId: "SYNTHETIC-OTHER",
			name: "合成人丙",
			segments: [
				{
					kind: "external",
					months: 12,
					company: "合成米",
					title: "仓库管理员",
					extracted: { skills: ["微信小程序"] },
				},
				{
					kind: "external",
					months: 12,
					company: "合成小米",
					title: "合成销售",
					extracted: { skills: ["销售"] },
				},
			],
		},
	]);
	const restore = setPiiDetectorForTests(async (texts) =>
		texts.map((text) =>
			[...text.matchAll(/小米|李宁/g)].map((m) => ({
				start: m.index,
				end: m.index + m[0].length,
				kind: "person",
			})),
		),
	);
	const turns: CopilotTurn[] = [];
	const capture = exploreAndCapture([
		[
			"discover",
			{ relation: "experience", column: "company", match: ["[[M1]]"] },
		],
		["find", { patterns: ["[[M1]]"] }],
	]);
	const queries: string[] = [];
	const company = {
		from: "experience",
		mode: "must",
		label: "在[[M1]]做微信小程序",
		where: "e.company ilike :c",
		params: { c: "%[[M1]]%" },
		seek: { patterns: ["微信小程序"], criterion: "符合：微信小程序" },
	};
	const education = {
		from: "person",
		mode: "boost",
		label: "本科优先",
		where: "p.education = :v",
		params: { v: "本科" },
	};
	async function ask(text: string, query: string, fromTurnId?: string) {
		const events: CopilotStreamEvent[] = [];
		const done = answerCopilotStep((t) => {
			turns.push(t);
			return t.replies.length
				? "已列出"
				: [["ask_search", { query, fromTurnId }]];
		});
		await runCopilotTurn(
			actor,
			{
				messages: [{ role: "user", text }],
				context: { ...page, turnId: fromTurnId },
				today: "2026-12-16",
			},
			{ onEvent: (event) => events.push(event) },
		).finally(done);
		const search = events.findLast((event) => event.type === "search");
		assert.ok(search?.type === "search");
		assert.equal(search.search.status, "ready");
		return search.search.turnId;
	}
	try {
		await answering(
			(text, base) => {
				queries.push(text);
				if (text.includes("本科"))
					return { conditions: [...base, education], note: null };
				if (text.includes("去掉"))
					return { conditions: base.slice(1), note: null };
				if (text.includes("加上"))
					return {
						conditions: [
							...base,
							{
								...company,
								label: "在[[M2]]工作",
								params: { c: "%[[M2]]%" },
								seek: undefined,
							},
						],
						note: null,
					};
				return {
					conditions: [company],
					note: { says: "按[[M1]]的经历筛选", current: null, options: [] },
				};
			},
			async () => {
				const id = await ask("在小米做过微信小程序", "在[[M1]]做过微信小程序");
				const first = (await loadThread(actor.id, id))?.at(-1);
				assert.ok(first?.spec);
				assert.notEqual(rubricVersion(first.spec), rubricVersion());
				assert.doesNotMatch(rubricVersion(first.spec), /小米/);
				assert.deepEqual(await protectedSearchTerms("other-account", [id]), []);
				assert.equal(first.said, "在小米做过微信小程序");
				assert.equal(first.notes?.says, "按小米的经历筛选");
				assert.equal(first.spec.conditions[0]?.label, "在小米做微信小程序");
				assert.ok(
					first.trace?.some(
						(step) =>
							step.tool === "discover" &&
							step.discovery.kind === "names" &&
							step.discovery.found[0]?.values.includes("合成小米"),
					),
				);
				assert.partialDeepStrictEqual(turns.at(-1)?.replies[0], {
					status: "ready",
					total: 1,
					people: [{ personId: "[[P1]]" }],
				});
				const { turnId: copied } = await createTurn(
					actor.id,
					{ kind: "spec", spec: first.spec },
					UI_ORIGIN,
					id,
				);
				const next = await ask("本科优先", "本科优先", copied);
				assert.deepEqual(await protectedSearchTerms(actor.id, [next]), [
					"小米",
				]);
				const chain = await loadThread(actor.id, next);
				assert.equal(chain?.length, 3);
				assert.deepEqual(
					chain?.at(-1)?.spec?.conditions[0],
					first.spec.conditions[0],
				);
				const removed = await ask("去掉小米那条", "去掉[[M1]]那条", next);
				assert.deepEqual(
					(await loadThread(actor.id, removed))
						?.at(-1)
						?.spec?.conditions.map((c) => c.label),
					["本科优先"],
				);
				const added = await ask(
					"加上李宁或李宁",
					"加上[[M1]]或[[M2]]",
					removed,
				);
				assert.deepEqual(await protectedSearchTerms(actor.id, [added]), [
					"小米",
					"李宁",
				]);
				const last = (await loadThread(actor.id, added))?.at(-1);
				assert.equal(last?.spec?.conditions.at(-1)?.label, "在李宁工作");
				assert.notEqual(
					rubricVersion(last?.spec ?? undefined),
					rubricVersion(first.spec),
				);
				const retry = await createTurn(
					actor.id,
					{ kind: "sentence", text: "去掉第一条，只保留李宁" },
					UI_ORIGIN,
					added,
				);
				assert.ok(retry.compile);
				await failCompile(retry.compile, "stopped");
				const restarted = await restartTurn(actor.id, retry.turnId);
				assert.ok(restarted && (await launchCompile(restarted)));
				assert.deepEqual(
					(await loadThread(actor.id, retry.turnId))?.at(-1)?.spec?.conditions,
					last?.spec?.conditions.slice(1),
				);
			},
		);
	} finally {
		capture.stop();
		restore();
	}
	assert.ok(queries.includes("在[[M1]]做过微信小程序"));
	assert.ok(queries.includes("去掉[[M1]]那条"));
	assert.ok(queries.includes("加上[[M2]]或[[M2]]"));
	assert.ok(queries.includes("去掉第一条，只保留[[M2]]"));
	assert.ok(capture.bodies.some((b) => b.includes("逐段判断经历")));
	assert.ok(capture.bodies.some((b) => b.includes("之前的对话")));
	assert.ok(capture.bodies.some((b) => b.includes("合成[[M1]]")));
	for (const body of [...turns.map((t) => t.body), ...capture.bodies])
		assert.doesNotMatch(body, /小米|李宁|合成人[甲乙丙]|SYNTHETIC-/);
});

test("简称按公司和岗位缩小范围后再截断，工号只走可见范围内的等值查找", async () => {
	for (let i = 0; i < 20; i++)
		await addExternalCandidate({
			personId: `SYNTHETIC-Z-${String(i).padStart(2, "0")}`,
			name: "张合成",
			range: PUBLIC_RANGE,
			addedBy: actor.id,
			company: i >= 18 ? "合成海岸" : "合成星空",
			title: i === 19 ? "支付开发" : "后端开发",
		});
	await addEmployee({
		personId: "SYNTHETIC-ID-A",
		empId: "E789",
		name: "同名甲",
		org: ORG,
		title: "支付运营",
	});
	await addEmployee({
		personId: "SYNTHETIC-ID-B",
		empId: "E7890",
		name: "同名甲",
		org: ORG,
		title: "电商运营",
	});
	await addEmployee({
		personId: "SYNTHETIC-ID-C",
		empId: "E7891",
		name: "同名甲",
		org: "合成不可见集团",
		title: "电商运营",
	});
	const turns: CopilotTurn[] = [];
	const end = answerCopilotStep((t) => {
		turns.push(t);
		switch (t.replies.length) {
			case 0:
				return [["find_people", { q: "[[M1]]" }]];
			case 1:
				return [
					["find_people", { q: "[[M1]]", company: "合成海岸", role: "支付" }],
				];
			case 2:
				return [["find_people", { q: "[[M2]]" }]];
			case 3:
				return [["ask_search", { query: "在[[M2]]工作" }]];
			default:
				return "确认工号[[M2]]";
		}
	});
	const result = await runCopilotTurn(actor, {
		messages: [
			{ role: "user", text: "张总在合成海岸做支付，另一人工号：Ｅ７８９" },
		],
		context: page,
		today: "2026-12-16",
	}).finally(end);
	for (const t of turns)
		assert.doesNotMatch(t.body, /张合成|张总|同名甲|E789|Ｅ７８９|SYNTHETIC-/);
	const replies = turns.at(-1)?.replies ?? [];
	assert.equal(replies.length, 4);
	assert.partialDeepStrictEqual(replies[0], { total: 20, hasMore: true });
	assert.partialDeepStrictEqual(replies[1], {
		total: 1,
		hasMore: false,
		people: [{ role: "合成海岸 · 支付开发" }],
	});
	assert.partialDeepStrictEqual(replies[2], {
		total: 1,
		hasMore: false,
		people: [{ role: "支付运营" }],
	});
	assert.match(JSON.stringify(replies[3]), /工号/);
	assert.equal(result.reply, "确认工号（已隐藏）");
	assert.equal((await lookupCandidates(actor, "张合成")).people.length, 15);
	assert.partialDeepStrictEqual(
		await lookupCandidates(actor, "张总 海岸 支付"),
		{ total: 1, hasMore: false, people: [{ personId: "SYNTHETIC-Z-19" }] },
	);
	assert.equal((await lookupCandidates(actor, "工号：E7891")).total, 0);
	assert.equal(
		(await lookupCandidates(actor, "工号： E789")).people[0]?.personId,
		"SYNTHETIC-ID-A",
	);
});

test("原文位置仅对应最新用户句的那次提及，规范化和同字面都不串行", async () => {
	const codec = new TurnCodec(actor);
	const text = "🌿㍿[[P999]] 给张总发消息，张总明天再联系。";
	const { context, messages } = await codec.conversation(
		[
			{ role: "user", text: "张总" },
			{ role: "assistant", text: "张总" },
			{ role: "user", text },
		],
		page,
	);
	assert.deepEqual(context.sameSpelling, [["[[M1]]", "[[M2]]", "[[M3]]"]]);
	assert.match(messages.at(-1)?.text ?? "", /\[\[M2\]\].*\[\[M3\]\]/);
	assert.equal(codec.sourceRange("[[M1]]"), undefined);
	assert.equal(codec.sourceRange("[[M2]]")?.start, text.indexOf("张总"));
	assert.equal(codec.sourceRange("[[M3]]")?.end, text.lastIndexOf("张总") + 2);
	await assert.rejects(
		codec.decode("propose_operations", {
			sources: [{ index: 0, ref: "[[M1]]" }],
		}),
	);
	await assert.rejects(
		codec.decode("propose_operations", {
			operations: [{ touch: { appendNotes: "张总同意了" } }],
		}),
	);
	await assert.rejects(
		codec.decode("search_talent", { company: ["[[M987]]"] }),
	);
});

test("同事只按账号共用引用，看到名字不产生转交权限", async () => {
	const codec = new TurnCodec(actor);
	const output = await codec.output("get_person_profile", {
		owner: { id: "colleague-a", name: "合成同事" },
		touches: [
			{ authorId: "colleague-a", author: "合成同事" },
			{ authorId: "colleague-b", author: "合成同事" },
		],
	});
	assert.deepEqual(output, {
		owner: { name: "[[U1]]" },
		touches: [{ author: "[[U1]]" }, { author: "[[U2]]" }],
	});
	const transfer = (userId: string) =>
		codec.decode("propose_operations", { toUserId: userId });
	await assert.rejects(transfer("[[U1]]"));
	await codec.output("list_assignees", {
		people: [{ id: "colleague-a", name: "合成同事" }],
	});
	assert.deepEqual(await transfer("[[U1]]"), { toUserId: "colleague-a" });
	await assert.rejects(transfer("[[U2]]"));
});

test("提议按用户消息定位出处，不能拿历史提及代替本次原话，重开仍可核实", async () => {
	const { startCopilotRun } = await import("#/agents/workspace/runs");
	const { loadCopilotSession } = await import(
		"#/capabilities/workspace/sessions"
	);
	const personId = "SYNTH-QUOTE";
	await addExternalCandidate({
		personId,
		name: "合成晨星",
		addedBy: actor.id,
		range: PUBLIC_RANGE,
	});
	const restore = setPiiDetectorForTests(async (texts) =>
		texts.map((text) =>
			[...text.matchAll(/合成晨星/g)].map((m) => ({
				start: m.index,
				end: m.index + m[0].length,
				kind: "person",
			})),
		),
	);
	const text = "🌿㍿ 合成晨星，周五联系，电话 １３８００００００００。";
	const turns: CopilotTurn[] = [];
	const finish = answerCopilotStep((turn) => {
		turns.push(turn);
		if (turn.replies.length === 2) return "请确认。";
		return [
			[
				"propose_operations",
				{
					rows: [
						{
							ref: turn.replies.length ? "[[M2]]" : "[[M1]]",
							op: {
								kind: "record_touch",
								personId: "[[P1]]",
								touch: { notes: "周五联系" },
							},
						},
					],
				},
			],
		];
	});
	try {
		const run = await startCopilotRun(
			actor,
			{
				today: "2026-12-16",
				messages: [
					{ role: "user", text: "之前提过合成晨星" },
					{ role: "user", text },
				],
				context: { page: "person", personId },
			},
			text,
		);
		await run.done;
		const detail = await loadCopilotSession(actor, run.session.id);
		const proposal = detail?.messages.at(-1)?.proposal;
		const source = proposal?.sources?.r1;
		assert.ok(source);
		assert.equal(source.messageId, run.userMessageId);
		assert.equal(
			detail?.messages
				.find((m) => m.id === source.messageId)
				?.text.slice(source.start, source.end),
			"合成晨星",
		);
		assert.equal(turns.length, 3);
		assert.match(JSON.stringify(turns[1]?.replies[0]), /error/);
		for (const turn of turns)
			assert.doesNotMatch(
				turn.body,
				/合成晨星|SYNTH-QUOTE|13800000000|１３８００００００００/,
			);
		assert.doesNotMatch(
			JSON.stringify(proposal?.sources),
			/合成晨星|１３８００００００００/,
		);
	} finally {
		finish();
		restore();
	}
});
