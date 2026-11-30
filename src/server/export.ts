import "@tanstack/react-start/server-only";
import { pool } from "#/db";
import type { ResultPerson } from "#/search/result";
import { recordPeople } from "./audit";
import { canExport } from "./data";

/** 每份工作簿在交付前按当前资料权限复核全部人选，并记成一次导出。 */
export async function recordExport(
	user: string,
	rows: readonly Pick<ResultPerson, "personId" | "accessKey">[],
) {
	const selected = rows.map(({ personId, accessKey }) => ({
		personId,
		accessKey,
	}));
	if (!(await canExport({ account: user }, selected)))
		throw new Error("导出的名单无效");
	await recordPeople(pool, {
		action: "export",
		userId: user,
		personIds: selected.map((p) => p.personId),
	});
}
