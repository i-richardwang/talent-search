import { listSearchParams } from "../-components/admin-page";

export type AuditSearch = ReturnType<typeof listSearchParams> & {
	view?: "access";
};

export function auditSearch(s: Record<string, unknown>): AuditSearch {
	return {
		...listSearchParams(s),
		view: s.view === "access" ? "access" : undefined,
	};
}
