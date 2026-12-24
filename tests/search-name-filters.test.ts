import assert from "node:assert/strict";
import { after, test } from "node:test";
import { claim, experience, person } from "./conditions";
import { seed, setup } from "./fixture";
import { listing } from "./listing";

const teardown = await setup();
after(teardown);
const { search } = listing(await import("#/capabilities/search/search"));

await seed([
	{
		personId: "N1",
		name: "合成保留经历",
		school: "合成大学_%",
		segments: [
			{
				title: "工程师",
				company: "合成保留公司",
				kind: "external",
				months: 12,
			},
			{ title: "工程师", company: "合成排除公司", kind: "external", months: 6 },
			{
				title: "工程师",
				department: "合成部门",
				departmentPath: "合成总部/合成排除部门",
				months: 12,
			},
		],
	},
	{
		personId: "N2",
		name: "合成排除事业部",
		school: "合成大学_%",
		segments: [{ title: "工程师", department: "合成排除事业部", months: 12 }],
	},
	{
		personId: "N3",
		name: "合成相近校名",
		school: "合成大学甲乙",
		segments: [{ title: "工程师", department: "合成其他部门", months: 12 }],
	},
	{ personId: "N4", name: "合成无经历", school: "合成大学_%", segments: [] },
	{
		personId: "N5",
		name: "合成待业",
		school: "合成大学_%",
		segments: [
			{
				unemployed: true,
				kind: "external",
				company: "合成排除公司",
				months: 12,
			},
		],
	},
]);

const exclude = experience({ mode: "exclude", company: ["合成排除"] });
const ids = (result: Awaited<ReturnType<typeof search>>) =>
	result.results.map((row) => row.person.personId);

for (const [name, base] of [
	["人员查询", person("school", "合成大学")],
	["经历查询", claim("工程师")],
] as const) {
	test(`${name}的公司、部门筛选与背景门槛一致，和排除同时生效`, async () => {
		for (const [more, field, names, expected] of [
			[[], "company", ["合成排除公司"], ["N1"]],
			[[], "department", ["合成排除部门"], ["N1"]],
			[[], "department", ["合成排除"], ["N1", "N2"]],
			[[], "company", ["合成排除公司", "合成保留公司"], ["N1"]],
			[[exclude], "department", ["合成排除"], ["N2"]],
			[[exclude], "company", ["合成保留公司"], []],
		] as const) {
			const conditions = [base, ...more];
			const view = await search({ conditions }, null, { [field]: names });
			const gate = await search(
				{
					conditions: [...conditions, experience({ [field]: names })],
				},
				null,
			);
			assert.deepEqual(ids(view).sort(), expected);
			assert.equal(view.total, expected.length);
			assert.deepEqual(ids(view), ids(gate));
			assert.deepEqual(view.facets, gate.facets);
		}
	});

	test(`${name}的学校筛选与人员门槛一致，百分号和下划线按字面匹配`, async () => {
		const conditions = [base];
		const view = await search({ conditions }, null, { school: ["合成大学_%"] });
		const gate = await search(
			{
				conditions: [...conditions, person("school", "合成大学_%")],
			},
			null,
		);
		assert.deepEqual(
			ids(view),
			name === "人员查询" ? ["N1", "N2", "N4", "N5"] : ["N1", "N2"],
		);
		assert.deepEqual(ids(view), ids(gate));
		assert.deepEqual(view.facets, gate.facets);
	});
}
