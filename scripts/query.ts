import "@tanstack/react-start/server-only";
import { routeLabel } from "#/capabilities/search/evidence";
import type { Claim } from "#/capabilities/search/query";
import { parseQuery } from "#/capabilities/search/query-syntax";
import { placeOf } from "#/capabilities/search/result";
import { search } from "#/capabilities/search/search";
import { dots, period } from "#/kernel/format";
import { pool } from "#/platform/db";

function claimText(c: Claim) {
	return [
		c.seek.patterns.join("/"),
		c.where !== "true" && `where:${c.where}`,
		c.params && `params:${JSON.stringify(c.params)}`,
		c.minMonths && `minMonths:${c.minMonths}`,
	]
		.filter(Boolean)
		.join(" ");
}

const SHOWN = 8;

const q = process.argv.slice(2).join(" ");
if (!q) throw new Error('用法：bun run query "查询词"');

const t0 = Date.now();
const outcome = await search({ conditions: parseQuery(q) }, null);
if (outcome.order === "person")
	throw new Error("查询得有说了做过什么的经历主张，只有门槛排不出名次");
const { claims, results, total } = outcome;
const ms = Date.now() - t0;

const shown = claims.map(claimText).join(", ");
const top = results.slice(0, SHOWN);

console.log(`查询「${q}」→ 条件 [${shown}]`);
console.log(`命中 ${total} 人，${ms}ms；以下是排在最前的 ${top.length} 个\n`);
for (const r of top) {
	const e = r.person;
	console.log(
		`${r.depth.toFixed(3)}  ${e.name} ${e.personId}  ${e.curDept} / ${e.curTitle}`,
	);
	const seen = new Set<number>();
	for (const h of r.evidence) {
		if (seen.has(h.claim)) continue;
		seen.add(h.claim);
		const name = (claims[h.claim] as Claim).label;
		console.log(
			`     ${name} ←[${routeLabel(h.route)}${h.phrase ? `「${dots(h.engagement, h.phrase)}」` : ""}] ${period(h.startDate, h.endDate)} ${placeOf(h)} ${h.title}${h.seq ? ` (${h.seq})` : ""}`,
		);
	}
}
await pool.end();
