import assert from "node:assert/strict";
import { test } from "node:test";
import { restrictedRangeNote } from "#/kernel/visibility";

const PUBLIC = { visibility: "public", org_path: null } as const;
const tech = { visibility: "org", org_path: "示例科技>技术中心" } as const;
const product = { visibility: "org", org_path: "示例科技>产品中心" } as const;

test("没有资料或有任意一份全公司可见的资料，不标注可见范围", () => {
	assert.equal(restrictedRangeNote([]), null);
	assert.equal(restrictedRangeNote([PUBLIC]), null);
	assert.equal(restrictedRangeNote([tech, PUBLIC]), null);
	assert.equal(restrictedRangeNote([PUBLIC, tech, product]), null);
});

test("资料全部限定组织时写末级组织名，多个组织按出现顺序去重合并", () => {
	assert.equal(restrictedRangeNote([tech, tech]), "仅技术中心可见");
	assert.equal(
		restrictedRangeNote([tech, product, tech]),
		"仅技术中心、产品中心可见",
	);
});
