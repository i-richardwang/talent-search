import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { opened, type Pick, select } from "#/routes/s/$turnId/-lib/picks";

const row = (rank: number) => ({
	pick: {
		personId: `T000${rank}`,
		name: `样例${rank}`,
		rank,
	} satisfies Pick,
});

const FIRST = row(1);
const LIST = [FIRST, row(2), row(3), row(4)];
const TURN = "turn-a";

const ids = (state: ReturnType<typeof opened>) => [...state.picked.keys()];

describe("选择状态", () => {
	test("点一下选中名单上的人，再点一下取消；不在名单上的人点不中", () => {
		let state = select(opened(TURN, LIST), {
			personId: "T0002",
			type: "toggle",
		});
		assert.deepEqual(ids(state), ["T0002"]);
		state = select(state, { personId: "T0002", type: "toggle" });
		assert.deepEqual(ids(state), []);
		const same = select(state, { personId: "T0009", type: "toggle" });
		assert.equal(same, state);
	});

	test("名单换了一份：还在名单上的换成新的那一行，被筛掉的留着原来的样子", () => {
		let state = opened(TURN, LIST);
		state = select(state, { ids: ["T0001", "T0003"], type: "check" });
		const moved = row(3);
		const next = [moved, row(4)];
		state = select(state, { rows: next, turnId: TURN, type: "show" });
		assert.deepEqual(ids(state), ["T0001", "T0003"]);
		assert.equal(state.picked.get("T0003"), moved.pick);
		assert.equal(state.picked.get("T0001"), FIRST.pick);
	});

	test("勾选框只管名单上的人：被筛掉的已选人不因为没勾上而丢掉", () => {
		let state = opened(TURN, LIST);
		state = select(state, { ids: ["T0001", "T0002"], type: "check" });
		state = select(state, {
			rows: [row(2), row(3)],
			turnId: TURN,
			type: "show",
		});
		state = select(state, { ids: ["T0003"], type: "check" });
		assert.deepEqual(ids(state).sort(), ["T0001", "T0003"]);
	});

	test("连选把两人之间的都选中，已选的不取消", () => {
		let state = select(opened(TURN, LIST), {
			personId: "T0004",
			type: "toggle",
		});
		state = select(state, { from: 0, to: 2, type: "pickRange" });
		assert.deepEqual(ids(state).sort(), ["T0001", "T0002", "T0003", "T0004"]);
	});

	test("移除不要求那个人在名单上", () => {
		let state = select(opened(TURN, LIST), {
			personId: "T0001",
			type: "toggle",
		});
		state = select(state, { rows: [row(2)], turnId: TURN, type: "show" });
		state = select(state, { personId: "T0001", type: "remove" });
		assert.equal(state.picked.size, 0);
	});

	test("名单与不符的人各选各的，切过去再切回来都还在", () => {
		const show = (
			state: ReturnType<typeof opened>,
			view: "roster" | "excluded",
			rows: typeof LIST,
		) => select(state, { rows, turnId: TURN, type: "show", view });
		let state = select(opened(TURN, LIST), {
			ids: ["T0001", "T0002"],
			type: "check",
		});
		state = show(state, "excluded", [row(7), row(8)]);
		assert.deepEqual(ids(state), [], "名单里选的不算到不符的人里");
		state = select(state, { personId: "T0007", type: "toggle" });
		state = show(state, "roster", LIST);
		assert.deepEqual(ids(state), ["T0001", "T0002"]);
		// 人离开名单时，正看着哪一份都能把他从名单的选中里去掉。
		state = show(state, "excluded", [row(7), row(8)]);
		state = select(state, {
			from: "roster",
			personId: "T0001",
			type: "remove",
		});
		assert.deepEqual(ids(state), ["T0007"]);
		state = show(state, "roster", LIST);
		assert.deepEqual(ids(state), ["T0002"]);
	});

	test("换一条记录就清空", () => {
		let state = select(opened(TURN, LIST), {
			ids: ["T0001", "T0002"],
			type: "check",
		});
		state = select(state, { rows: LIST, turnId: "turn-b", type: "show" });
		assert.equal(state.picked.size, 0);
		assert.equal(state.turnId, "turn-b");
	});
});
