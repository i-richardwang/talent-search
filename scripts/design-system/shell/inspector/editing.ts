import type { Draft, TokenPreview } from "../../shared/tokens/draft";

export interface Editing {
	draft: Draft;
	previewDraft: Draft;
	onEdit: (draft: Draft) => void;
	onPreview: (preview: TokenPreview | null) => void;
}
