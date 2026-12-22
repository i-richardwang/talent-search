import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseQuery } from "#/capabilities/search/query-syntax";
import { emptyReason, inactiveReason } from "#/kernel/search/empty";
import type { SearchFilters } from "#/kernel/search/params";
import { legacyCondition, withIds } from "#/kernel/search/query";
import { NOTHING_TO_READ, type Reading } from "#/kernel/search/verification";

const UNMET = { kind: "unmet", nobody: [] };

function why(args: {
	filters?: SearchFilters;
	pool?: number;
	total?: number;
	reading?: Partial<Reading>;
	nobody?: string[];
}) {
	return emptyReason({
		filters: args.filters ?? {},
		pool: args.pool ?? args.total ?? 0,
		total: args.total ?? 0,
		reading: { ...NOTHING_TO_READ, ...args.reading },
		nobody: async () => args.nobody ?? [],
	});
}

const inactive = (query: string) =>
	inactiveReason({ conditions: parseQuery(query) });

test("有人就没有成因：要不要画空态和空态说什么是同一个问题", async () => {
	assert.equal(await why({ total: 3 }), null);
});

describe("没有启用的条件", () => {
	test("条件全被停用——和「没有这样的人」正好相反", () => {
		assert.deepEqual(inactive("~渠道运营,~+带团队"), { kind: "allDisabled" });
		assert.deepEqual(inactive("~-实习"), { kind: "allDisabled" });
	});

	test("全是换不成的旧条件：说旧条件停用了；还有 HR 自己停用的，就还能启用", () => {
		const legacy = withIds([legacyCondition({ label: "校名很长" })]);
		assert.deepEqual(inactiveReason({ conditions: legacy }), {
			kind: "allLegacy",
		});
		assert.deepEqual(
			inactiveReason({ conditions: [...legacy, ...parseQuery("~渠道运营")] }),
			{ kind: "allDisabled" },
		);
	});

	test("一个条件都没有", () => {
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
			pool: 0,
			total: 0,
			reading: NOTHING_TO_READ,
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

describe("有候选人，但一个也没确认", () => {
	test("最前的一批还没读完：不算没有结果", async () => {
		assert.equal(
			await why({
				pool: 200,
				reading: {
					excluded: 3,
					frontierUnread: 147,
					remaining: 197,
					unread: 197,
				},
			}),
			null,
		);
	});

	test("最前的一批都读过、都不符：报出不符与没读的人数，筛着也一样", async () => {
		for (const filters of [{}, { level: ["P7"] }])
			assert.deepEqual(
				await why({
					filters,
					pool: 200,
					reading: {
						excluded: 150,
						frontierUnread: 0,
						remaining: 50,
						unread: 50,
					},
				}),
				{ kind: "allExcluded", excluded: 150, remaining: 50 },
			);
	});
});
