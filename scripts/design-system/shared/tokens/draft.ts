import { parseColor, sameColor } from "../color";
import {
	isColorToken,
	isSharedValue,
	numericToken,
	parseNumeric,
	type Scope,
	type Theme,
} from "./registry";

export type TokenValues = Record<string, string>;
export type Draft = Record<Scope, TokenValues>;
export type Baseline = Record<Theme, TokenValues>;

const SCOPES = ["light", "dark", "shared"] as const;

export interface TokenPreview {
	scope: Scope;
	key: string;
	value: string;
}

export const emptyDraft = (): Draft => ({ dark: {}, light: {}, shared: {} });

export const draftEntries = (draft: Draft) =>
	SCOPES.flatMap((scope) =>
		Object.entries(draft[scope]).map(([key, value]) => ({ key, scope, value })),
	).sort((a, b) => a.key.localeCompare(b.key));

export const changeCount = (draft: Draft) => draftEntries(draft).length;

export function resetTokens(
	draft: Draft,
	scope: Scope,
	keys: readonly string[],
): Draft {
	return {
		...draft,
		[scope]: Object.fromEntries(
			Object.entries(draft[scope]).filter(([key]) => !keys.includes(key)),
		),
	};
}

export function isDraft(value: unknown): value is Draft {
	if (!value || typeof value !== "object") return false;
	const candidate = value as Record<string, unknown>;
	if (Object.keys(candidate).sort().join() !== "dark,light,shared")
		return false;
	return SCOPES.every((scope) => {
		const values = candidate[scope];
		if (!values || typeof values !== "object" || Array.isArray(values))
			return false;
		return Object.entries(values).every(
			([key, raw]) =>
				typeof raw === "string" &&
				(scope === "shared"
					? isSharedValue(key, raw)
					: isColorToken(key) && !!parseColor(raw)),
		);
	});
}

export function draftModel(baseline: Baseline) {
	const originalValue = (scope: Scope, key: string) =>
		baseline[scope === "shared" ? "light" : scope][key];

	const tokenValue = (draft: Draft, scope: Scope, key: string): string => {
		const value = draft[scope][key] ?? originalValue(scope, key);
		if (value === undefined) throw new Error(`没有令牌 ${key}`);
		return value;
	};

	const updateToken = (
		draft: Draft,
		scope: Scope,
		key: string,
		value: string,
	): Draft => {
		const original = originalValue(scope, key) ?? "";
		const numeric = numericToken(key);
		const unchanged =
			scope !== "shared"
				? sameColor(value, original)
				: numeric
					? parseNumeric(numeric, value) === parseNumeric(numeric, original)
					: value.trim() === original.trim();
		return unchanged
			? resetTokens(draft, scope, [key])
			: { ...draft, [scope]: { ...draft[scope], [key]: value } };
	};

	const pruneDraft = (draft: Draft): Draft =>
		SCOPES.reduce(
			(pruned, scope) =>
				Object.entries(draft[scope]).reduce(
					(next, [key, value]) => updateToken(next, scope, key, value),
					pruned,
				),
			emptyDraft(),
		);

	return { originalValue, pruneDraft, tokenValue, updateToken };
}
