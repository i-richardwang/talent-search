import "@tanstack/react-start/server-only";
import { parseQuery } from "#/capabilities/search/query-syntax";
import { search } from "#/capabilities/search/search";
import { dots, period } from "#/kernel/format";
import { overflowText } from "#/kernel/search/empty";
import { routeLabel } from "#/kernel/search/evidence";
import type { Claim } from "#/kernel/search/query";
import { placeOf } from "#/kernel/search/result";
import { pool } from "#/platform/db";
import { predicateText, scopeOf } from "#/platform/db/predicate-sql";

function claimText(c: Claim) {
	return [
		c.seek.patterns.join("/"),
		c.predicate.kind !== "true" &&
			`where:${predicateText(c.predicate, scopeOf(c)).where}`,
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
const ms = Date.now() - t0;
if (outcome.order === "unlisted") {
	console.log(
		`查询「${q}」列不出名单，${ms}ms：${overflowText(outcome.overflow)}`,
	);
	await pool.end();
	process.exit(1);
}
if (outcome.order === "person")
	throw new Error("查询得有说了做过什么的经历主张，只有门槛排不出名次");
const { claims, results, total } = outcome;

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
