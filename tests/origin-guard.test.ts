import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { rejectForeignOrigin } from "#/platform/http/origin-guard";

describe("rejectForeignOrigin", () => {
	const previous = process.env.BETTER_AUTH_URL;
	before(() => {
		process.env.BETTER_AUTH_URL = "https://target.example";
	});
	after(() => {
		if (previous === undefined) delete process.env.BETTER_AUTH_URL;
		else process.env.BETTER_AUTH_URL = previous;
	});

	function call(host: string, origin?: string) {
		const headers = new Headers({ host });
		if (origin !== undefined) headers.set("origin", origin);
		return rejectForeignOrigin(
			new Request("https://target.example/api/ping", { headers }),
		);
	}

	test("畸形 Host 头一律返回 403", () => {
		for (const bad of [
			"attacker.com@target.example",
			"target.example/x",
			"target.example/",
			"target.example?a=1",
			"target.example#frag",
			"target.example\\x",
			"target.example\x01",
			"target.example:",
			"user:pass@target.example",
			"other.example",
		]) {
			assert.equal(call(bad)?.status, 403, `应当拒绝 Host: ${bad}`);
		}
	});

	test("反代场景下同主机名不同端口的合法 Host、大写域名与 IPv6 放行", () => {
		assert.equal(call("target.example"), null);
		assert.equal(call("TARGET.EXAMPLE"), null);
		assert.equal(call("target.example:8443"), null);
		assert.equal(call("target.example:8443", "https://target.example"), null);

		const saved = process.env.BETTER_AUTH_URL;
		process.env.BETTER_AUTH_URL = "http://[::1]:3100";
		try {
			assert.equal(call("[::1]:3100"), null);
			assert.equal(call("[::1]:8443"), null);
		} finally {
			process.env.BETTER_AUTH_URL = saved;
		}
	});

	test("跨源 Origin 返回 403", () => {
		assert.equal(
			call("target.example", "https://attacker.example")?.status,
			403,
		);
		assert.equal(call("target.example", "http://target.example")?.status, 403);
	});
});
