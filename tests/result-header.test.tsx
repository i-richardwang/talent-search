import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { internalWordsIn } from "#/kernel/internal-words";
import { ResultHeader } from "#/routes/s/$turnId/-components/result-state";
import type { ListWait } from "#/routes/s/$turnId/-lib/nav-phase";
import { visibleText } from "./render";

const render = (wait: ListWait | null = null, total = 38) =>
	visibleText(
		renderToStaticMarkup(
			<ResultHeader listed={{ order: "evidence", total }} wait={wait} />,
		),
	);

describe("这份名单是什么", () => {
	test("人数和排序依据都在", () => {
		assert.deepEqual(internalWordsIn(render()), []);
		assert.match(render(), /^38\s*人 · 按匹配度排序$/);
		assert.match(render(null, 1_200), /^1,200\s*人/);
	});

	test("等待时这一格只说在做什么，不写人数", () => {
		const seen = render({ list: "dim", phase: "searching", since: null });
		assert.match(seen, /正在搜索/);
		assert.doesNotMatch(seen, /38/);
	});
});
