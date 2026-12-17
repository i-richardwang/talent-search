import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { compileConditions } from "#/capabilities/search/compile";
import {
	emptyReason,
	type Incomplete,
	inactiveReason,
} from "#/capabilities/search/empty";
import type { SearchFilters } from "#/capabilities/search/params";
import { parseQuery } from "#/capabilities/search/query-syntax";

const UNMET = { kind: "unmet", nobody: [] };

function why(args: {
	filters?: SearchFilters;
	total?: number;
	incomplete?: Incomplete;
	nobody?: string[];
}) {
	return emptyReason({
		filters: args.filters ?? {},
		total: args.total ?? 0,
		incomplete: args.incomplete,
		nobody: async () => args.nobody ?? [],
	});
}

const inactive = (query: string) =>
	inactiveReason(compileConditions(parseQuery(query)));

test("有人就没有成因：要不要画空态和空态说什么是同一个问题", async () => {
	assert.equal(await why({ total: 3 }), null);
});

describe("候选人还没确认完", () => {
	const incomplete = { above: "P7" };

	test("名单上没人、候选人没确认完：说的是还没确认完和确认到了哪一档，不是没有这样的人，也不怪筛选", async () => {
		const reason = { kind: "incomplete", above: "P7" };
		assert.deepEqual(await why({ incomplete }), reason);
		assert.deepEqual(
			await why({ filters: { level: ["P7"] }, incomplete }),
			reason,
			"排在筛选太窄前面：没确认的那些人就在这份筛选里",
		);
	});

	test("名单上有人就没有成因，哪怕候选人没确认完", async () => {
		assert.equal(await why({ total: 3, incomplete }), null);
	});
});

describe("没有启用的条件", () => {
	test("条件全被停用——和「没有这样的人」正好相反", () => {
		assert.deepEqual(inactive("~渠道运营,~+带团队"), { kind: "allDisabled" });
		assert.deepEqual(inactive("~-实习"), { kind: "allDisabled" });
	});

	test("一个条件都没解析出来", () => {
		assert.deepEqual(inactive(""), { kind: "noConditions" });
	});
});

describe("有条件但没人", () => {
	test("单独就没有人的那几项原样带上：说的是确定的事", async () => {
		assert.deepEqual(await why({ nobody: ["x"] }), {
			kind: "unmet",
			nobody: ["x"],
		});
	});

	test("筛着的时候先怪筛选，不去数哪一项没有人", async () => {
		let counted = false;
		const reason = await emptyReason({
			filters: { level: ["P7"] },
			total: 0,
			incomplete: undefined,
			nobody: async () => {
				counted = true;
				return [];
			},
		});
		assert.deepEqual(reason, { kind: "filtered" });
		assert.equal(counted, false);
	});

	test("什么都没筛还是空：每一项都有人时是凑不到一起", async () => {
		assert.deepEqual(await why({}), UNMET);
	});
});
