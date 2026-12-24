import assert from "node:assert/strict";
import { after, before, describe, mock, test } from "node:test";
import { seed, setup } from "./fixture";

const teardown = await setup();
after(teardown);

const { claimReviewWords, receiveReview, rejectReview } = await import(
	"#/surfaces/http/review-http"
);
const { reviewApiOpen } = await import("#/capabilities/corpus/review-judge");
const { claimReviewBatch, reviewLimitOf } = await import(
	"#/capabilities/corpus/work-queue"
);
const { openWords } = await import("#/capabilities/corpus/judgment");
const { reviewVersion } = await import("#/capabilities/corpus/review-guide");
const { pool } = await import("#/platform/db");

const TOKEN = "test-token";
const baseUrl = process.env.BETTER_AUTH_URL;
process.env.BETTER_AUTH_URL = "http://x";
after(() => {
	if (baseUrl === undefined) delete process.env.BETTER_AUTH_URL;
	else process.env.BETTER_AUTH_URL = baseUrl;
});

function request(body: BodyInit | object, extra?: HeadersInit): Request {
	return new Request("http://x/api/review", {
		method: "POST",
		headers: { authorization: `Bearer ${TOKEN}`, host: "x", ...extra },
		body:
			typeof body === "string" ||
			body instanceof Uint8Array ||
			body instanceof ReadableStream
				? (body as BodyInit)
				: JSON.stringify(body),
	});
}

function bearer(value?: string, host = "x"): Request {
	return new Request("http://x/api/review", {
		headers: { ...(value ? { authorization: value } : {}), host },
	});
}

function external() {
	const judge = process.env.REVIEW_JUDGE;
	const token = process.env.REVIEW_TOKEN;
	process.env.REVIEW_JUDGE = "external";
	process.env.REVIEW_TOKEN = TOKEN;
	return () => {
		if (judge === undefined) delete process.env.REVIEW_JUDGE;
		else process.env.REVIEW_JUDGE = judge;
		if (token === undefined) delete process.env.REVIEW_TOKEN;
		else process.env.REVIEW_TOKEN = token;
	};
}

async function queue(word: string, people: number, near: unknown[] = []) {
	const { rows } = await pool.query<{ id: number }>(
		`insert into review_word (fn_version, word, people, writers, near)
		 values ($1, $2, $3, $3, $4::jsonb) returning id`,
		[reviewVersion(), word, people, JSON.stringify(near)],
	);
	const id = rows[0]?.id;
	assert.ok(id);
	return id;
}

async function stored(word: string) {
	const { rows } = await pool.query<{ model: string; output: unknown }>(
		"select model, output from conclusion where kind = 'review' and output ->> 'word' = $1",
		[word],
	);
	return rows;
}

/** 调度下一轮与这里要验的事无关，换成空操作。 */
async function submit(input: Request) {
	const response = await receiveReview(input, async () => {});
	assert.equal(response.headers.get("cache-control"), "no-store");
	return { status: response.status, body: await response.json() };
}

test("判定已持久化时，调度故障不把接收结果改成失败", async () => {
	const { Route } = await import("#/routes/api/review");
	const restore = external();
	const logged = mock.method(console, "error", () => {});
	try {
		await seed([
			{
				personId: "R000",
				name: "合成调度人",
				segments: [
					{
						kind: "external",
						months: 12,
						extracted: { skills: ["合成调度能力"] },
					},
				],
			},
		]);
		const id = await queue("合成调度能力", 3);
		const handlers = Route.options.server?.handlers;
		assert.ok(handlers && typeof handlers !== "function");
		const post = handlers.POST;
		assert.equal(typeof post, "function");
		assert.ok(typeof post === "function");
		const response = await post({
			request: request({
				id,
				guideIdentity: reviewVersion(),
				judge: "synthetic",
				judgment: { why: "独立能力", kind: "自成一项", target: "" },
			}),
		} as Parameters<typeof post>[0]);
		assert.ok(response instanceof Response);
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), { accepted: true });
		assert.deepEqual(
			(await stored("合成调度能力")).map((row) => row.model),
			["agent:synthetic"],
		);
		assert.equal(logged.mock.callCount(), 1);
		assert.match(
			String(logged.mock.calls[0]?.arguments[1]),
			/后台任务没有启动/,
		);
	} finally {
		logged.mock.restore();
		restore();
	}
});

describe("鉴权", () => {
	const judgeBefore = process.env.REVIEW_JUDGE;
	before(() => {
		process.env.REVIEW_JUDGE = "external";
	});
	after(() => {
		if (judgeBefore === undefined) delete process.env.REVIEW_JUDGE;
		else process.env.REVIEW_JUDGE = judgeBefore;
		delete process.env.REVIEW_TOKEN;
	});
	const refusal = (input: Request) => rejectReview(input)?.status;

	test("没配 token 时这条路根本不通", () => {
		delete process.env.REVIEW_TOKEN;
		assert.equal(reviewApiOpen(), false);
		assert.equal(refusal(bearer(`Bearer ${TOKEN}`)), 404);
	});

	test("判定不归外部时，凭据正确也不放行", () => {
		process.env.REVIEW_TOKEN = TOKEN;
		for (const judge of ["model", "off"]) {
			process.env.REVIEW_JUDGE = judge;
			assert.equal(reviewApiOpen(), false, `REVIEW_JUDGE=${judge} 该关着`);
			assert.equal(refusal(bearer(`Bearer ${TOKEN}`)), 404);
		}
		process.env.REVIEW_JUDGE = "external";
	});

	test("开启后只认配置的那个 token，未带和带错都拒绝", () => {
		process.env.REVIEW_TOKEN = TOKEN;
		assert.equal(reviewApiOpen(), true);
		assert.equal(refusal(bearer(`Bearer ${TOKEN}`)), undefined);
		assert.equal(refusal(bearer(`bearer   ${TOKEN}`)), undefined);
		assert.equal(refusal(bearer("Bearer wrong-token")), 401);
		assert.equal(refusal(bearer(`Bearer ${TOKEN} extra`)), 401);
		assert.equal(refusal(bearer(TOKEN)), 401);
		assert.equal(refusal(bearer()), 401);
	});

	test("Host 不符或跨源的请求，凭据正确也不放行", () => {
		process.env.REVIEW_TOKEN = TOKEN;
		assert.equal(refusal(bearer(`Bearer ${TOKEN}`, "other.invalid")), 403);
		const foreign = bearer(`Bearer ${TOKEN}`);
		foreign.headers.set("origin", "http://other.invalid");
		assert.equal(refusal(foreign), 403);
		assert.equal(
			rejectReview(foreign)?.headers.get("cache-control"),
			"no-store",
		);
	});

	test("未知的整理模式直接报错", () => {
		process.env.REVIEW_JUDGE = "typo";
		assert.throws(() => reviewApiOpen(), /REVIEW_JUDGE=typo 无效/);
		process.env.REVIEW_JUDGE = "external";
	});
});

describe("取词的 limit", () => {
	test("缺失、非法用默认值，超上限取上限，不否掉整次请求", () => {
		assert.equal(reviewLimitOf("http://x/api/review"), 20);
		assert.equal(reviewLimitOf("http://x/api/review?limit=abc"), 20);
		assert.equal(reviewLimitOf("http://x/api/review?limit=0"), 20);
		assert.equal(reviewLimitOf("http://x/api/review?limit=-3"), 20);
		assert.equal(reviewLimitOf("http://x/api/review?limit=5"), 5);
		assert.equal(reviewLimitOf("http://x/api/review?limit=9999"), 100);
	});
});

describe("提交判定的形状", () => {
	const judgment = { why: "同义", kind: "同一件事", target: "数据分析" };
	const identity = reviewVersion();
	let restore: () => void;
	before(() => {
		restore = external();
	});
	after(() => restore());
	const TOO_BIG = { status: 413, body: { error: "提交内容超过 64 KiB" } };

	test("格式不对的判定不写库", async () => {
		for (const [body, why] of [
			["不是 JSON", /不是 JSON/],
			[[1, 2, 3], /缺 id/],
			[{ judge: "hr-bot", judgment }, /缺 id/],
			[{ id: 1.5, judge: "hr-bot", judgment }, /缺 id/],
			[{ id: 1, judgment }, /guideIdentity/],
			[{ id: 1, guideIdentity: "", judgment }, /guideIdentity/],
			[{ id: 1, guideIdentity: 7, judgment }, /guideIdentity/],
			[{ id: 1, guideIdentity: identity, judgment }, /judge/],
			[
				{ id: 1, guideIdentity: identity, judge: "名字里有汉字", judgment },
				/judge/,
			],
			[
				{ id: 1, guideIdentity: identity, judge: "a".repeat(41), judgment },
				/judge/,
			],
			[
				{ id: 1, guideIdentity: identity, judge: "hr-bot" },
				/judgment 不是对象/,
			],
			[
				{ id: 1, guideIdentity: identity, judge: "hr-bot", judgment: [] },
				/judgment 不是对象/,
			],
			[
				{
					id: 1,
					guideIdentity: identity,
					judge: "hr-bot",
					judgment: "同一件事",
				},
				/judgment 不是对象/,
			],
			[
				{ id: 1, guideIdentity: identity, judge: "hr-bot", judgment: null },
				/judgment 不是对象/,
			],
		] as [string | object, RegExp][]) {
			const got = await submit(request(body));
			assert.equal(got.status, 400, `${JSON.stringify(body)} 该被拦下`);
			assert.match(got.body.error, why);
		}
		assert.equal(
			(await pool.query("select from conclusion where kind = 'review'"))
				.rowCount,
			(await stored("合成调度能力")).length,
		);
	});

	test("超过上限的判定不解析", async () => {
		assert.deepEqual(
			await submit(request({ id: 1, big: "x".repeat(70_000) })),
			TOO_BIG,
		);
	});

	test("流式正文越过上限立即取消，不等待发送结束或信任长度头", async () => {
		let reads = 0;
		let cancelled = false;
		const body = new ReadableStream<Uint8Array>(
			{
				pull(controller) {
					reads++;
					controller.enqueue(new Uint8Array(32 * 1024));
				},
				cancel() {
					cancelled = true;
				},
			},
			{ highWaterMark: 0 },
		);
		assert.deepEqual(
			await submit(request(body, { "content-length": "1" })),
			TOO_BIG,
		);
		assert.equal(reads, 3);
		assert.equal(cancelled, true);
	});

	test("判定上限按 UTF-8 字节计算", async () => {
		const body = JSON.stringify({ id: 1, big: "词".repeat(23_000) });
		assert.ok(body.length < 64 * 1024);
		assert.ok(Buffer.byteLength(body, "utf8") > 64 * 1024);
		assert.deepEqual(await submit(request(body)), TOO_BIG);
	});

	test("大小在解码前核验，UTF-8 BOM 也计入正文", async () => {
		const raw = JSON.stringify({ id: 1 }).padEnd(64 * 1024, " ");
		assert.deepEqual(await submit(request(raw)), {
			status: 400,
			body: { error: "缺 guideIdentity" },
		});
		const bytes = new TextEncoder().encode(`\uFEFF${raw}`);
		assert.deepEqual(await submit(request(bytes)), TOO_BIG);
	});
});

describe("提交判定", () => {
	let id = 0;
	let restore: () => void;

	before(async () => {
		restore = external();
		await seed([
			{
				personId: "R001",
				name: "甲",
				segments: [
					{
						kind: "external",
						months: 12,
						extracted: { skills: ["数据分析", "数据分析工作"] },
					},
				],
			},
		]);
		id = await queue("数据分析工作", 2, [{ word: "数据分析", people: 3 }]);
	});
	after(() => restore());

	const answer = (judgment: unknown, extra: object = {}) =>
		submit(
			request({
				guideIdentity: reviewVersion(),
				id,
				judge: "hr-bot",
				judgment,
				...extra,
			}),
		);

	test("取词同时给出词、参考词与标准的同一份身份", async () => {
		const view = await claimReviewBatch(20);
		const word = view.words.find((one) => one.id === id);
		assert.ok(word);
		assert.equal(word.word, "数据分析工作");
		assert.equal(word.people, 2);
		assert.deepEqual(word.near, [{ word: "数据分析", people: 3 }]);
		assert.equal(word.guideIdentity, reviewVersion());
		assert.equal(view.guide.identity, word.guideIdentity);
		assert.match(view.guide.text, /同一件事/);

		const response = await claimReviewWords(bearer(`Bearer ${TOKEN}`));
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.deepEqual(await response.json(), JSON.parse(JSON.stringify(view)));
	});

	test("不合指南的判定当场退回、不入库，改对了再交才算", async () => {
		assert.deepEqual(
			await answer({ why: "…", kind: "差不多", target: "外人", extra: 1 }),
			{ status: 400, body: { error: "判定不符合当前词和参考词的指南" } },
		);
		assert.deepEqual(
			await answer({ why: "…", kind: "同一件事", target: "外人" }),
			{ status: 400, body: { error: "判定不符合当前词和参考词的指南" } },
		);
		assert.deepEqual(await stored("数据分析工作"), []);
		assert.ok(
			(await openWords(pool, reviewVersion())).some((one) => one.id === id),
		);

		const judgment = { why: "同义", kind: "同一件事", target: "数据分析" };
		assert.deepEqual(await answer(judgment), {
			status: 200,
			body: { accepted: true },
		});
		assert.deepEqual(await stored("数据分析工作"), [
			{ model: "agent:hr-bot", output: { word: "数据分析工作", judgment } },
		]);
		assert.equal(
			(await openWords(pool, reviewVersion())).some((one) => one.id === id),
			false,
		);
	});

	test("第二份判定不算，不存在的词分开说", async () => {
		const judgment = { why: "同义", kind: "同一件事", target: "数据分析" };
		assert.equal((await answer(judgment, { judge: "another" })).status, 409);
		assert.equal((await answer(judgment, { id: 10_000_000 })).status, 404);
		assert.equal(
			(await answer(judgment, { guideIdentity: "review-v0:old" })).status,
			404,
		);
		assert.deepEqual(
			(await stored("数据分析工作")).map((row) => row.model),
			["agent:hr-bot"],
		);
	});
});
