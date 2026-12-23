import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ROUTES, type Route } from "#/kernel/experience";
import { HIT } from "#/kernel/search/catalog";
import { bestEvidencePerClaim, routeLabel } from "#/kernel/search/evidence";
import type { Claim } from "#/kernel/search/query";
import { claim } from "./conditions";
import { evidence as row } from "./rows";

const evidence = (claim: number, route: Route) => row({ claim, route });

const claims = (...what: string[]): Claim[] => what.map((w) => claim(w));

describe("来源的写法", () => {
	test("每一类来源各有确切的写法", () => {
		const says = {
			role: "任职记录",
			title: "岗位",
			skill: "技能",
			description: "简历原文",
			department: "任职部门",
			company: "公司",
		};
		assert.deepEqual(
			Object.fromEntries(ROUTES.map((r) => [r, routeLabel(r)])),
			says,
		);
		assert.deepEqual(HIT.columns.route.says, says, "条件说明里用同一套叫法");
	});
});

describe("每条主张取最好的那条命中", () => {
	test("按主张的顺序对齐，不按命中的顺序", () => {
		const best = bestEvidencePerClaim(
			[evidence(1, "skill"), evidence(0, "role")],
			claims("算法", "运营"),
		);
		assert.deepEqual(
			best.map((h) => h?.route),
			["role", "skill"],
		);
	});

	test("同一条主张有多条时取展示列表中排在第一的那条", () => {
		const best = bestEvidencePerClaim(
			[evidence(0, "description"), evidence(0, "role")],
			claims("算法"),
		);
		assert.equal(best[0]?.route, "description");
	});
});
