import assert from "node:assert/strict";
import {
	type Listing,
	listingOf,
	type SearchOutcome,
} from "#/kernel/search/result";

type Listed<M> = {
	[K in keyof M]: M[K] extends (...args: infer A) => Promise<SearchOutcome>
		? (...args: A) => Promise<Listing>
		: M[K];
};

/** 检索模块里返回搜索结果的几个函数，换成必须列得出名单、直接给回名单的样子。 */
export function listing<M extends object>(module: M): Listed<M> {
	const wrapped = Object.entries(module).map(([name, value]) =>
		["search", "searchAs", "execute"].includes(name)
			? [
					name,
					async (...args: unknown[]) => {
						const outcome: SearchOutcome = await value(...args);
						const listed = listingOf(outcome);
						assert.ok(listed, `列不出名单：${JSON.stringify(outcome)}`);
						return listed;
					},
				]
			: [name, value],
	);
	return Object.fromEntries(wrapped);
}
