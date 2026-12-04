import { createContext, use } from "react";
import { type CatalogPage, requirePage } from "../shared/catalog";
import type { PreviewState } from "../shared/protocol";
import { tokenValue } from "../shared/source";
import {
	COMPONENT_TIERS,
	type ComponentSizing,
	componentLabel,
	numericToken,
	numericValue,
	TIER_LABEL,
	type TierOf,
} from "../shared/tokens/registry";

export const PreviewStateContext = createContext<PreviewState | null>(null);

export function usePreviewState(): PreviewState {
	const state = use(PreviewStateContext);
	if (!state) throw new Error("页要画在预览页里");
	return state;
}

export function useCurrentPage(): CatalogPage {
	return requirePage(usePreviewState().page);
}

export function useTokenNumber() {
	const { draft } = usePreviewState();
	return (key: string) => {
		const token = numericToken(key);
		if (!token) throw new Error(`${key} 不是数值令牌`);
		return numericValue(token, tokenValue(draft, "shared", key));
	};
}

export function useTier<G extends ComponentSizing>(group: G): TierOf<G> {
	const { sizeTier } = usePreviewState();
	const tiers: readonly TierOf<G>[] = COMPONENT_TIERS[group];
	const tier = tiers.find((item) => item === sizeTier);
	if (!tier)
		throw new Error(`${componentLabel(group)}没有${TIER_LABEL[sizeTier]}档`);
	return tier;
}
