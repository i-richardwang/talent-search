import type { PgViewWithSelection } from "drizzle-orm/pg-core";
import { cacheByModules, type ModuleSet, moduleActive } from "#/kernel/modules";
import {
	type CATALOG,
	type CatalogRelation,
	HIT,
	RELATIONS,
	type RelationName,
} from "#/kernel/search/catalog";
import type {
	catalogEducation,
	catalogExperience,
	catalogInterview,
	catalogInterviewRound,
	catalogPerson,
	catalogRating,
	catalogScale,
	catalogStatus,
	catalogTouch,
} from "./schema";

type Views = {
	person: typeof catalogPerson;
	experience: typeof catalogExperience;
	education: typeof catalogEducation;
	rating: typeof catalogRating;
	status: typeof catalogStatus;
	scale: typeof catalogScale;
	touch: typeof catalogTouch;
	interview: typeof catalogInterview;
	interview_round: typeof catalogInterviewRound;
};

type ViewColumns<V> =
	V extends PgViewWithSelection<string, boolean, infer F>
		? keyof F & string
		: never;

type Declared<R extends RelationName> = keyof (typeof CATALOG)[R]["columns"] &
	string;

type Mismatch = {
	[R in RelationName]:
		| Exclude<Declared<R>, ViewColumns<Views[R]>>
		| Exclude<ViewColumns<Views[R]>, Declared<R>>;
}[RelationName];
type Nothing<T extends never> = T;
/** 目录与视图有任何一列对不上，这里就编译不过。 */
export type CatalogMatchesViews = Nothing<Mismatch>;

function narrowed(r: CatalogRelation, modules: ModuleSet): CatalogRelation {
	const columns = Object.entries(r.columns).filter(([, c]) =>
		moduleActive(c.module, modules),
	);
	return columns.length === Object.keys(r.columns).length
		? r
		: { ...r, columns: Object.fromEntries(columns) };
}

/** 当前部署能查的关系与列。 */
export const activeCatalog: (
	modules: ModuleSet,
) => ReadonlyMap<string, CatalogRelation> = cacheByModules(
	(modules) =>
		new Map(
			RELATIONS.filter((r) => moduleActive(r.module, modules)).map((r) => [
				r.name,
				narrowed(r, modules),
			]),
		),
);

const ALIAS: Readonly<Record<string, string>> = {
	person: "；人的条件里别名是 p",
	experience: "；经历条件里别名是 e",
};

export function catalogText(modules: ModuleSet): string {
	const relation = (r: CatalogRelation, alias: string) =>
		[
			`${r.name}（${r.label}，一行是${r.rows}${alias}）`,
			...Object.entries(r.columns).map(
				([name, c]) =>
					`  ${name} ${c.type}：${c.label}。${c.meaning}${c.values === "ordinal" ? "（有高低）" : c.values === "enum" ? "（有限取值）" : ""}`,
			),
			...r.notes.map((n) => `  · ${n}`),
		].join("\n");
	return [...activeCatalog(modules).values()]
		.flatMap((r) => [
			relation(r, ALIAS[r.name] ?? ""),
			...(r.name === "experience"
				? [relation(HIT, "；只在写了 seek 的经历条件里，别名是 h")]
				: []),
		])
		.join("\n\n");
}
