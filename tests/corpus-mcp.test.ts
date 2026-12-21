import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Writable } from "node:stream";
import { text } from "node:stream/consumers";
import { after, type TestContext, test } from "node:test";
import {
	Client,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { answerChat, answerCorpusStep, seed, setup } from "./fixture";

const teardown = await setup();
after(teardown);
const { Route } = await import("#/routes/api/mcp/$scope");
const { runTask } = await import("#/agents/corpus/tasks");
const { listAudit } = await import("#/platform/audit/audit");

async function connect(t: TestContext, url: URL, token: string) {
	const client = new Client({ name: "synthetic-agent", version: "1" });
	t.after(() => client.close());
	await client.connect(
		new StreamableHTTPClientTransport(url, {
			requestInit: { headers: { authorization: `Bearer ${token}` } },
		}),
	);
	return client;
}

async function call(
	client: Client,
	name: string,
	args: Record<string, unknown>,
) {
	const result = await client.callTool({ name, arguments: args });
	const block = result.content[0];
	assert.ok(block?.type === "text");
	assert.ok(!result.isError, block.text);
	assert.deepEqual(result.structuredContent, JSON.parse(block.text));
	return JSON.parse(block.text);
}

test("外部 agent 凭各自的凭据，通过 Streamable HTTP 领取并交回解析与词表判定", async (t) => {
	const tokens = {
		DERIVE_TOKEN: "synthetic-derive",
		REVIEW_TOKEN: "synthetic-review",
	};
	Object.assign(process.env, tokens, {
		DERIVE_MODE: "external",
		REVIEW_JUDGE: "external",
	});
	for (const kind of ["sync", "derive"] as const)
		assert.equal((await runTask(kind, { trigger: "cli" }))?.failure, null);

	const contentTypes = new Set<string | null>();
	const http = createServer(async (req, res) => {
		try {
			const path = new URL(req.url ?? "/", "http://localhost");
			const scope = path.pathname.split("/").pop() ?? "";
			assert.equal(path.pathname, `/api/mcp/${scope}`);
			const handlers = Route.options.server?.handlers;
			assert.ok(handlers && typeof handlers !== "function");
			const handler =
				req.method === "GET"
					? handlers.GET
					: req.method === "DELETE"
						? handlers.DELETE
						: handlers.POST;
			assert.ok(typeof handler === "function");
			const headers = new Headers();
			for (const [name, value] of Object.entries(req.headers))
				if (value !== undefined) headers.set(name, String(value));
			const request = new Request(path, {
				method: req.method,
				headers,
				body: req.method === "POST" ? await text(req) : undefined,
			});
			const response = await handler({
				request,
				params: { scope },
			} as Parameters<typeof handler>[0]);
			assert.ok(response instanceof Response);
			contentTypes.add(
				response.headers.get("content-type")?.split(";")[0] ?? null,
			);
			res.writeHead(response.status, Object.fromEntries(response.headers));
			if (response.body) await response.body.pipeTo(Writable.toWeb(res));
			else res.end();
		} catch (error) {
			res.writeHead(500).end(String(error));
		}
	});
	await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
	t.after(() => {
		http.closeAllConnections();
		http.close();
	});
	const address = http.address();
	assert.ok(address && typeof address === "object");
	const origin = `http://127.0.0.1:${address.port}`;
	process.env.BETTER_AUTH_URL = origin;
	const deriveUrl = new URL("/api/mcp/derive", origin);
	const reviewUrl = new URL("/api/mcp/review", origin);
	const derive = await connect(t, deriveUrl, tokens.DERIVE_TOKEN);
	const review = await connect(t, reviewUrl, tokens.REVIEW_TOKEN);
	assert.deepEqual(
		(await derive.listTools()).tools.map((tool) => tool.name).sort(),
		["derive_list", "derive_submit"],
	);
	assert.deepEqual(
		(await review.listTools()).tools.map((tool) => tool.name).sort(),
		["review_list", "review_submit"],
	);
	const bearer = { authorization: `Bearer ${tokens.REVIEW_TOKEN}` };
	assert.equal((await fetch(deriveUrl)).status, 401);
	assert.equal((await fetch(deriveUrl, { headers: bearer })).status, 401);
	assert.equal(
		(
			await fetch(reviewUrl, {
				headers: { ...bearer, origin: "https://other.invalid" },
			})
		).status,
		403,
	);
	assert.equal(
		(await fetch(reviewUrl, { headers: { ...bearer, host: "other.invalid" } }))
			.status,
		403,
	);
	assert.equal((await fetch(reviewUrl, { headers: bearer })).status, 405);
	assert.equal(
		(
			await fetch(reviewUrl, {
				method: "POST",
				headers: { ...bearer, "content-type": "application/json" },
				body: " ".repeat(65 * 1024),
			})
		).status,
		413,
	);
	for (const kind of ["extract", "align"]) {
		const { standard, inputs, instructions, schema } = await call(
			derive,
			"derive_list",
			{ kind, limit: 100 },
		);
		assert.ok(inputs.length > 0);
		assert.ok(instructions && schema);
		const { id } = inputs[0];
		const result =
			kind === "extract"
				? { items: [{ text: "合成能力", depth: "做过" }] }
				: { seq: "" };
		const response = await call(derive, "derive_submit", {
			kind,
			standard,
			results: [
				{ id, result: {} },
				...inputs.map(({ id }: { id: number }) => ({ id, result })),
				{ id, unable: true },
			],
		});
		assert.deepEqual(response.results, [
			{ id, status: "invalid" },
			...inputs.map(({ id }: { id: number }) => ({ id, status: "accepted" })),
			{ id, status: "conflict" },
		]);
		assert.deepEqual((await call(derive, "derive_list", { kind })).inputs, []);
	}
	assert.equal((await listAudit("外部解析服务", 1)).total, 0);
	const accesses = await listAudit("外部解析服务", 1, "access");
	assert.equal(accesses.total, 2);
	assert.ok(accesses.rows.every((r) => r.people > 1));
	for (const kind of ["derive", "review"] as const)
		assert.equal((await runTask(kind, { trigger: "cli" }))?.failure, null);
	const { words, guide } = await call(review, "review_list", { limit: 1 });
	assert.equal(words.length, 1);
	assert.equal(guide.identity, words[0].guideIdentity);
	const answer = {
		id: words[0].id,
		guideIdentity: guide.identity,
		judge: "synthetic",
		judgment: { kind: "自成一项", why: "合成测试", target: "" },
	};
	process.env.DERIVE_TOKEN = tokens.REVIEW_TOKEN;
	try {
		assert.equal((await fetch(reviewUrl, { headers: bearer })).status, 404);
	} finally {
		process.env.DERIVE_TOKEN = tokens.DERIVE_TOKEN;
	}
	const invalid = await review.callTool({
		name: "review_submit",
		arguments: {
			...answer,
			judgment: { kind: "同一件事", why: "合成反例", target: words[0].word },
		},
	});
	assert.deepEqual(invalid.structuredContent, {
		status: "invalid",
		error: "判定不符合当前词和参考词的指南",
	});
	assert.deepEqual(await call(review, "review_submit", answer), {
		accepted: true,
	});
	const duplicate = await review.callTool({
		name: "review_submit",
		arguments: answer,
	});
	assert.ok(duplicate.isError && duplicate.content[0]?.type === "text");
	assert.deepEqual(duplicate.structuredContent, {
		error: "这个词已经有人判过了",
		status: "taken",
	});
	assert.equal((await runTask("review", { trigger: "cli" }))?.failure, null);
	const { pool } = await import("#/platform/db");
	const term = await pool.query("select reviewed_at from term where word=$1", [
		words[0].word,
	]);
	assert.ok(term.rows[0]?.reviewed_at);
	assert.ok(contentTypes.has("text/event-stream"));
	process.env.REVIEW_JUDGE = "off";
	assert.equal((await fetch(reviewUrl, { headers: bearer })).status, 404);
});

async function unparse({ forget = false } = {}) {
	const { pool } = await import("#/platform/db");
	if (forget)
		await pool.query(
			"delete from conclusion where kind in ('extract','align')",
		);
	await pool.query(
		"update experience set extract_applied = null, align_applied = null",
	);
}

test("内置处理器一段经历问一次：不合格的回答带着拒收理由重答一次，只回文字记成未能作答，重跑不再问已有结论的输入", async () => {
	process.env.DERIVE_MODE = "model";
	const { pool } = await import("#/platform/db");
	const { deriveProgress } = await import("#/capabilities/corpus/tasks");
	assert.equal((await runTask("sync", { trigger: "cli" }))?.failure, null);
	await unparse({ forget: true });
	const attempts = new Map<string, string[][]>();
	let silent: string | undefined;
	const remove = answerCorpusStep(({ kind, prompt, errors }) => {
		if (kind !== "extract") return { seq: "" };
		const seen = attempts.get(prompt) ?? [];
		attempts.set(prompt, [...seen, errors]);
		if (seen.length === 0) return { items: "invalid" };
		silent ??= prompt;
		return prompt === silent ? "只回文字，不交结果" : { items: [] };
	});
	try {
		assert.equal((await runTask("derive", { trigger: "cli" }))?.failure, null);
	} finally {
		remove();
	}
	assert.ok(attempts.size > 1);
	for (const [first, second, ...more] of attempts.values()) {
		assert.deepEqual(first, []);
		assert.equal(second?.length, 1);
		assert.match(String(second?.[0]), /items/);
		assert.deepEqual(more, [], "一段经历最多问两次");
	}
	const { rows: conclusions } = await pool.query<{
		failed: boolean;
		n: number;
	}>(
		"select failed, count(*)::int as n from conclusion where kind = 'extract' group by failed order by failed",
	);
	assert.deepEqual(conclusions, [
		{ failed: false, n: attempts.size - 1 },
		{ failed: true, n: 1 },
	]);
	const state = await deriveProgress();
	assert.equal(state.done, state.total);
	assert.ok(
		(
			await pool.query(
				"select from experience where right(extract_applied, 1) = '!'",
			)
		).rowCount,
	);

	await unparse();
	let asked = 0;
	const restore = answerChat(() => {
		asked++;
		return { items: [] };
	});
	try {
		assert.equal((await runTask("derive", { trigger: "cli" }))?.failure, null);
	} finally {
		restore();
	}
	assert.equal(asked, 0);
	const again = await deriveProgress();
	assert.equal(again.done, again.total);
});

test("内置处理器等待模型时可同步，解析任务保持运行且同类任务不会重复启动", async () => {
	const { tasksState } = await import("#/capabilities/corpus/tasks");
	process.env.DERIVE_MODE = "model";
	assert.equal((await runTask("sync", { trigger: "cli" }))?.failure, null);
	await unparse({ forget: true });
	const asked = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	const restore = answerChat(async (system) => {
		asked.resolve();
		await resume.promise;
		return system.includes("HR 整理") ? { items: [] } : { seq: "" };
	});
	const task = runTask("derive", { trigger: "cli" });
	try {
		await Promise.race([
			asked.promise,
			task.then((result) => {
				throw new Error(result?.failure ?? "没有进入模型步骤");
			}),
		]);
		assert.equal((await runTask("sync", { trigger: "cli" }))?.failure, null);
		assert.equal(await runTask("derive", { trigger: "cli" }), null);
		const lane = (await tasksState()).lanes.find(
			(row) => row.kind === "derive",
		);
		assert.equal(lane?.latest?.outcome, "running");
	} finally {
		resume.resolve();
		try {
			assert.equal((await task)?.failure, null);
		} finally {
			restore();
		}
	}
});

test("整理等判定模型时可以同步和解析，同类任务不会重复启动", async () => {
	const { pool } = await import("#/platform/db");
	const { tasksState } = await import("#/capabilities/corpus/tasks");
	await pool.query("delete from review_word");
	await seed([
		{
			personId: "review-wait-fixture",
			name: "合成整理样例",
			segments: [
				{
					kind: "external",
					months: 1,
					extracted: { skills: ["等待时在判的词"] },
				},
			],
		},
	]);
	process.env.REVIEW_JUDGE = "model";
	const entered = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	const restore = answerChat(async (system) => {
		if (system.includes("HR 整理")) return { items: [] };
		entered.resolve();
		await resume.promise;
		return { kind: "自成一项", target: "", why: "合成判定" };
	});
	const review = runTask("review", { trigger: "cli" });
	try {
		await Promise.race([
			entered.promise,
			review.then((result) => {
				throw new Error(result?.failure ?? "没有进入判定步骤");
			}),
		]);
		for (const kind of ["sync", "derive"] as const)
			assert.equal((await runTask(kind, { trigger: "cli" }))?.failure, null);
		assert.equal(await runTask("review", { trigger: "cli" }), null);
		const lane = (await tasksState()).lanes.find(
			(row) => row.kind === "review",
		);
		assert.equal(lane?.latest?.outcome, "running");
	} finally {
		resume.resolve();
		try {
			assert.equal((await review)?.failure, null);
		} finally {
			restore();
			delete process.env.REVIEW_JUDGE;
		}
	}
});
