import assert from "node:assert/strict";
import { test } from "node:test";
import { VERIFY_FRONTIER } from "#/kernel/search/verification";
import type { QueueSelection } from "#/kernel/search/verification-queue";
import {
	began,
	finished,
	parseReach,
	type Reach,
} from "#/routes/s/$turnId/-lib/verify-reach";

const upTo = (from: number, to: number) =>
	Array.from({ length: to - from }, (_, i) => from + i);
const saw = (picked: number[], cursor: number, queueHash = "甲") => ({
	queueHash,
	cursor,
	picked,
});
const frontier: QueueSelection = { mode: "frontier" };
const more: QueueSelection = { mode: "more" };
const retry = (positions: number[]): QueueSelection => ({
	mode: "retry",
	positions,
	queueHash: "甲",
});

test("一批开始就记成没读完，读成了才划掉；接着看的位置只往后走", () => {
	const window = saw(upTo(0, 150), 150);
	const first = began(null, window, frontier);
	assert.deepEqual(first, {
		queueHash: "甲",
		cursor: 150,
		unfinished: [upTo(0, 150)],
	});
	const read = finished(first, window);
	assert.deepEqual(read.unfinished, []);
	const second = began(read, saw(upTo(150, 300), 300), more);
	assert.equal(second.cursor, 300);
	assert.deepEqual(second.unfinished, [upTo(150, 300)]);
	// 重试不带新位置，不把接着看的位置拉回去。
	const retried = began(second, saw([7], 0), retry([7]));
	assert.equal(retried.cursor, 300);
	// 后面看完了、从头补看时，位置跟着回到前面。
	assert.equal(began(second, saw([3], 20), more).cursor, 20);
});

test("一百五十人没读成、紧接着的第一百五十一人也没读成：各记各的一批，谁都不会丢，也不会拼成一批超过上限", () => {
	const first = began(null, saw(upTo(0, 150), 150), frontier);
	const both = began(first, saw([150], 151), more);
	assert.deepEqual(both.unfinished, [upTo(0, 150), [150]]);
	assert.ok(both.unfinished.every((batch) => batch.length <= VERIFY_FRONTIER));

	// 先重试 150，又没成：排到最前，下一次轮到前面那一批。
	const again = began(both, saw([150], 0), retry([150]));
	assert.deepEqual(again.unfinished, [[150], upTo(0, 150)]);
	// 前面那一批重试时只剩 0 到 148 没读完，读成后不牵连 150。
	const part = began(again, saw(upTo(0, 149), 0), retry(upTo(0, 150)));
	assert.deepEqual(part.unfinished, [upTo(0, 149), [150]]);
	const read = finished(part, saw(upTo(0, 149), 0));
	assert.deepEqual(read.unfinished, [[150]], "第一百五十一人始终还能重试");
	assert.equal(read.cursor, 151);
});

test("挑中的人才记着：中间跳过的人后来又要读，也不会混进重试里", () => {
	const reach = began(
		finished(began(null, saw([], 150), frontier), saw([], 150)),
		saw([299], 300),
		more,
	);
	assert.deepEqual(reach.unfinished, [[299]]);
	assert.equal(reach.cursor, 300);
});

test("接着看与自动核验扫过的一段里，旧批中没再挑中的就是读完了；没扫到的留着", () => {
	const old: Reach = {
		queueHash: "甲",
		cursor: 300,
		unfinished: [[3, 200], [299]],
	};
	const frontierAgain = began(old, saw([5], 150), frontier);
	assert.deepEqual(frontierAgain.unfinished, [[200], [299], [5]]);
	assert.equal(frontierAgain.cursor, 300);
	// 后面没有可看的，回头从头扫到尾：旧批全部以这次挑中的为准。
	const swept = began(old, saw([3, 299], 300), more);
	assert.deepEqual(swept.unfinished, [[3, 299]]);
});

test("候选人换过一批，旧位置与没读完的几批一起作废；存坏了的、旧版页面存下的当没有", () => {
	const old = began(null, saw(upTo(0, 150), 150), frontier);
	assert.deepEqual(began(old, saw([], 0, "乙"), retry(upTo(0, 150))), {
		queueHash: "乙",
		cursor: 0,
		unfinished: [],
	} satisfies Reach);
	assert.deepEqual(parseReach(JSON.stringify(old)), old);
	for (const bad of [
		null,
		"{坏的",
		JSON.stringify({ ...old, queueHash: "" }),
		JSON.stringify({ ...old, cursor: -1 }),
		...[null, [], [-1], [1, 1], ["1"], upTo(0, VERIFY_FRONTIER + 1)].map(
			(batch) => JSON.stringify({ ...old, unfinished: [batch] }),
		),
		"null",
		JSON.stringify({
			queueHash: "甲",
			cursor: 150,
			unfinished: { start: 0, end: 150 },
		}),
		JSON.stringify({ queueHash: "甲", cursor: 150, unfinished: null }),
	])
		assert.equal(parseReach(bad), null);
});
