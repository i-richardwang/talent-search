import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createServerEntry } from "@tanstack/react-start/server-entry";
import { quietOnDisconnect } from "#/platform/http/disconnect";

const left = new DOMException("The connection was closed.", "AbortError");

test("浏览器中途离开不当成故障打日志；真正的故障照样记下并回 500", async () => {
	const { mock: logged } = mock.method(console, "error", () => {});
	const answered = async (thrown: unknown, gone: boolean) => {
		logged.resetCalls();
		const browser = new AbortController();
		const { fetch } = createServerEntry({
			fetch: quietOnDisconnect(async () => {
				if (gone) browser.abort(left);
				throw thrown;
			}),
		});
		const response = await fetch(
			new Request("http://localhost:3100/", { signal: browser.signal }),
		);
		return [response.status, logged.callCount()];
	};
	try {
		assert.deepEqual(await answered(left, true), [499, 0]);
		const broken = new Error("合成的服务故障");
		assert.deepEqual(await answered(broken, false), [500, 1]);
		assert.deepEqual(
			await answered(broken, true),
			[500, 1],
			"人走了也不替真正的故障遮掩",
		);
		assert.deepEqual(
			await answered(left, false),
			[500, 1],
			"人还在，内部自己中止的仍是故障",
		);
	} finally {
		logged.restore();
	}
});
