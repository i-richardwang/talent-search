import type { PreviewPageId } from "../scripts/design-system/shared/catalog";
import {
	INITIAL_PREVIEW,
	type PreviewState,
} from "../scripts/design-system/shared/protocol";
import { emptyDraft } from "../scripts/design-system/shared/tokens/draft";

export const previewState = (
	page: PreviewPageId,
	overrides: Partial<PreviewState> = {},
): PreviewState => ({
	...INITIAL_PREVIEW,
	draft: emptyDraft(),
	page,
	...overrides,
});
