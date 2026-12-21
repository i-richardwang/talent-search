import assert from "node:assert/strict";
import { test } from "node:test";
import { getViewSelectedFields } from "drizzle-orm";
import type { ExperienceRecord } from "#/kernel/experience";
import type { PersonCard } from "#/kernel/person";
import { ORDINAL_RANK_COLUMN, ORDINAL_STREAM } from "#/kernel/search/ordinal";
import { CATALOG, rankOf } from "#/platform/db/catalog";
import {
	catalogPerson,
	type Experience,
	type PersonCard as PersonCardRow,
} from "#/platform/db/schema";

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;

// 界面只认核心层的形状；数据库行改了列，这两行在类型检查时报错。经历只带界面用得到的列。
const personCardInStep: Same<PersonCard, PersonCardRow> = true;
const experienceInStep: Same<
	ExperienceRecord,
	Pick<Experience, keyof ExperienceRecord>
> = true;

test("核心层手写的人员卡片与经历形状和数据库行一致", () => {
	assert.ok(personCardInStep && experienceInStep);
});

test("有高低之分的条件在核心层声明的档高列，就是人员目录里那一列", () => {
	const person = CATALOG.find((relation) => relation.name === "person");
	assert.ok(person);
	const viewColumns = Object.keys(getViewSelectedFields(catalogPerson));
	for (const field of Object.keys(ORDINAL_STREAM) as Array<
		keyof typeof ORDINAL_STREAM
	>) {
		const columns: string[] = Object.entries(person.columns)
			.filter(([, c]) => c.dimension === field && c.values === "ordinal")
			.map(([name]) => name);
		assert.equal(columns.length, 1, `${field} 在人员目录里只有一列`);
		const column = columns[0] ?? "";
		assert.equal(rankOf("person", column), ORDINAL_RANK_COLUMN[field]);
		assert.ok(viewColumns.includes(ORDINAL_RANK_COLUMN[field]));
	}
	assert.deepEqual(
		Object.keys(ORDINAL_RANK_COLUMN).sort(),
		Object.keys(ORDINAL_STREAM).sort(),
	);
});
