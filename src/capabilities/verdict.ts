import { DomainError } from "#/kernel/errors";
import { type PersonRole, roleLine } from "#/kernel/person-status";
import type { PreviewDiffEntry } from "#/kernel/workspace-ops";

export const change = (
	field: string,
	before: string | null | undefined,
	after: string | null | undefined,
): PreviewDiffEntry[] =>
	(before ?? null) === (after ?? null)
		? []
		: [{ field, before: before ?? null, after: after ?? null }];

export const personLabel = (p: PersonRole & { name: string }) => {
	const role = roleLine(p);
	return role ? `${p.name}（${role}）` : p.name;
};

/** 在 work 里抛出的业务拒绝都带上这一项的操作对象，预检才能指明拒绝的是哪一项。 */
export async function targeting<T>(
	target: string,
	work: () => Promise<T>,
): Promise<T> {
	try {
		return await work();
	} catch (error) {
		if (error instanceof DomainError && error.target === undefined)
			throw new DomainError(error.message, { target, cause: error });
		throw error;
	}
}
