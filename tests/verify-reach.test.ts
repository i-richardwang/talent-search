import assert from "node:assert/strict";
import { test } from "node:test";
import {
	began,
	finished,
	parseReach,
	type Reach,
} from "#/routes/s/$turnId/-lib/verify-reach";

const span = (start: number, end: number, queueHash = "甲") => ({
	queueHash,
	start,
	end,
});

test("一截开始就记成没读完，读成了才划掉；接着看的位置只往后走", () => {
	const first = began(null, span(0, 150), "frontier");
	assert.deepEqual(first, {
		queueHash: "甲",
		cursor: 150,
		unfinished: { start: 0, end: 150 },
	});
	const read = finished(first, span(0, 150));
	assert.equal(read.unfinished, null);
	const second = began(read, span(150, 300), "more");
	assert.equal(second.cursor, 300);
	assert.deepEqual(second.unfinished, { start: 150, end: 300 });
	// 重试前面那一截不把位置拉回去。
	const retried = began(second, span(0, 150), "retry");
	assert.equal(retried.cursor, 300);
	// 后面看完了、从头补看时，位置跟着回到前面。
	assert.equal(began(second, span(0, 20), "more").cursor, 20);
});

test("前一截还有人没读成又读了后一截：两截并在一起记，读成后一截只留下前一截", () => {
	const stuck = began(null, span(0, 150), "frontier");
	const both = began(stuck, span(150, 300), "more");
	assert.deepEqual(both.unfinished, { start: 0, end: 300 });
	assert.deepEqual(finished(both, span(150, 300)).unfinished, {
		start: 0,
		end: 150,
	});
	assert.deepEqual(finished(both, span(0, 150)).unfinished, {
		start: 150,
		end: 300,
	});
	assert.equal(finished(both, span(0, 300)).unfinished, null);
	assert.deepEqual(finished(both, span(100, 200)).unfinished, both.unfinished);
});

test("候选人换过一批，旧位置与没读完的那一截一起作废；存坏了当没有", () => {
	const old = began(null, span(0, 150), "frontier");
	assert.deepEqual(began(old, span(0, 0, "乙"), "retry"), {
		queueHash: "乙",
		cursor: 0,
		unfinished: null,
	} satisfies Reach);
	assert.deepEqual(parseReach(JSON.stringify(old)), old);
	assert.equal(parseReach(null), null);
	assert.equal(parseReach("{坏的"), null);
});
