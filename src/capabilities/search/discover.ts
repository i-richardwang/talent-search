import "@tanstack/react-start/server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { NameField } from "#/kernel/search/condition-label";
import type {
	CompanyFacts,
	Discovery,
	StreamFact,
} from "#/kernel/search/trace";
import { activeCatalog } from "#/platform/db/catalog";
import { catalogExperience, catalogSchema } from "#/platform/db/catalog-schema";
import { type Scope, withCorpusSnapshot } from "#/platform/db/snapshot";
import { enabledModules } from "#/platform/runtime/deployment";
import { lookupNames, valuesOf } from "./search";

const NAME_COLUMNS: Record<string, Record<string, NameField>> = {
	experience: { company: "company", department: "department" },
	person: { school: "school" },
	education: { school: "school" },
};

export async function streamFacts(scope: Scope): Promise<StreamFact[]> {
	return withCorpusSnapshot(scope, async (store) => {
		const { rows } = await store.execute<StreamFact>(sql`
			select s.stream, s.label, s.kind, s.period, 0 as suppressed,
				count(distinct r.person_id)::int as people,
				count(distinct r.period_start)::int as periods,
				to_char(min(r.period_start), 'YYYY-MM-DD') as first,
				(select json_build_object(
					'start', to_char(l.period_start, 'YYYY-MM-DD'),
					'end', to_char(max(l.period_end), 'YYYY-MM-DD'))
				 from employee_record l
				 where l.stream = s.stream
				   and l.period_start = (select max(m.period_start) from employee_record m
					where m.stream = s.stream)
				 group by l.period_start) as latest,
				coalesce((select array_agg(v.value order by v.rank) from scale v
					where v.stream = s.stream), '{}') as values
			from record_stream s left join employee_record r on r.stream = s.stream
			group by s.stream order by s.stream`);
		for (const fact of rows)
			if (fact.kind === "status") {
				const { values, suppressed } = await valuesOf(
					store,
					"status",
					"value",
					fact.stream,
				);
				fact.values = values.map((v) => v.name);
				fact.suppressed = suppressed;
			}
		return rows;
	});
}

export async function companyFacts(scope: Scope): Promise<CompanyFacts> {
	return withCorpusSnapshot(scope, async (store) => {
		const [tree, main, any, circles, natures, coverage] = [
			await store.execute<{ name: string; parent: string | null }>(
				sql`select name, parent from industry`,
			),
			await valuesOf(store, "experience", "main_industries"),
			await valuesOf(store, "experience", "industries"),
			await valuesOf(store, "experience", "company_circles"),
			await valuesOf(store, "experience", "company_nature"),
			await store.execute<{
				segments: number;
				recognized: number;
				labelled: number;
			}>(sql`
				select count(*)::int as segments,
					count(company_name)::int as recognized,
					count(industries)::int as labelled
				from ${catalogExperience()} where kind = 'external'`),
		];
		const peopleOf = ({ values }: typeof main) =>
			new Map(values.map((v) => [v.name, v.people]));
		const mainOf = peopleOf(main);
		const anyOf = peopleOf(any);
		const children = new Map<string | null, string[]>();
		for (const row of tree.rows)
			children.set(row.parent, [...(children.get(row.parent) ?? []), row.name]);
		const ordered: CompanyFacts["industries"] = [];
		const visit = (parent: string | null) => {
			const names = (children.get(parent) ?? []).sort(
				(a, b) =>
					(anyOf.get(b) ?? 0) - (anyOf.get(a) ?? 0) ||
					a.localeCompare(b, "zh-Hans-CN"),
			);
			for (const name of names) {
				ordered.push({
					name,
					parent,
					main: mainOf.get(name) ?? 0,
					any: anyOf.get(name) ?? 0,
				});
				visit(name);
			}
		};
		visit(null);
		return {
			industries: ordered,
			circles,
			natures,
			segments: coverage.rows[0]?.segments ?? 0,
			recognized: coverage.rows[0]?.recognized ?? 0,
			labelled: coverage.rows[0]?.labelled ?? 0,
		};
	});
}

export const DISCOVER_MATCH_MAX = 12;

export const discoverInput = z.object({
	relation: z
		.string()
		.trim()
		.min(1)
		.max(40)
		.optional()
		.meta({ description: "目录视图名，如 person、experience" }),
	column: z.string().trim().min(1).max(60).optional(),
	stream: z.string().trim().min(1).max(60).optional().meta({
		description: "查询 rating 或 status 的 value 时指定记录流名",
	}),
	match: z
		.array(z.string().trim().min(1).max(64))
		.max(DISCOVER_MATCH_MAX)
		.optional()
		.meta({ description: "按名称包含匹配的关键词列表" }),
});

type DiscoverInput = z.output<typeof discoverInput>;

export function normalizeMatch(list: readonly string[] = []): string[] {
	return [...new Set(list.map((w) => w.trim()).filter(Boolean))].slice(
		0,
		DISCOVER_MATCH_MAX,
	);
}

export async function discover(
	scope: Scope,
	input: DiscoverInput,
): Promise<Discovery> {
	if (!input.relation) return overview(scope);
	const catalog = activeCatalog(enabledModules());
	const relation = catalog.get(input.relation);
	if (!relation)
		return problem(
			`目录里没有 ${input.relation}；有 ${[...catalog.keys()].join("、")}`,
		);
	const column = input.column;
	if (!column) return problem(`要说看 ${relation.name} 的哪一列`);
	const declared = Object.hasOwn(relation.columns, column)
		? relation.columns[column]
		: undefined;
	if (!declared) return problem(`${relation.name} 没有 ${column} 这一列`);
	const subject = declared.label;
	const field = NAME_COLUMNS[relation.name]?.[column];
	if (field) {
		const names = input.match ?? [];
		if (names.length === 0)
			return problem(`${column} 按名字包含匹配：在 match 里写要找的名字`);
		return {
			kind: "names",
			subject,
			found: await lookupNames(
				scope,
				field,
				names,
				relation.name === "education",
			),
		};
	}
	if (!declared.values)
		return problem(
			`${column} 不是有限取值列，无法枚举；经历内容请通过 seek 的正则与判据检索`,
		);
	const byStream = relation.name === "rating" || relation.name === "status";
	const stream = byStream ? input.stream : undefined;
	if (byStream && column === "value" && !stream)
		return problem("各条记录流的取值不一样：在 stream 里写是哪一条流");
	const streamLabel = stream ? await labelOf(scope, stream) : null;
	if (stream && !streamLabel) return problem(`没有 ${stream} 这条记录流`);
	return {
		kind: "values",
		subject: streamLabel ? `${streamLabel}的${subject}` : subject,
		...(await withCorpusSnapshot(scope, (store) =>
			valuesOf(store, relation.name, column, stream),
		)),
	};
}

async function labelOf(scope: Scope, stream: string): Promise<string | null> {
	const { rows } = await withCorpusSnapshot(scope, (store) =>
		store.execute<{ label: string }>(
			sql`select label from record_stream where stream = ${stream}`,
		),
	);
	return rows[0]?.label ?? null;
}

function problem(text: string): Discovery {
	return { kind: "problem", problem: text };
}

async function overview(scope: Scope): Promise<Discovery> {
	const schema = sql.identifier(catalogSchema());
	const catalog = [...activeCatalog(enabledModules()).values()];
	const [counts, streams] = await Promise.all([
		withCorpusSnapshot(scope, async (store) => {
			const { rows } = await store.execute<Record<string, number>>(
				sql`select ${sql.join(
					catalog.map(
						(r, i) =>
							sql`(select count(*)::int from ${schema}.${sql.identifier(r.name)}) as ${sql.identifier(`n${i}`)}`,
					),
					sql`, `,
				)}`,
			);
			return catalog.map((r, i) => ({
				name: r.name,
				label: r.label,
				rows: rows[0]?.[`n${i}`] ?? 0,
			}));
		}),
		streamFacts(scope),
	]);
	return { kind: "overview", relations: counts, streams };
}
