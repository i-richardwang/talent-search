import { isPreviewPageId, type PreviewPageId } from "./catalog";
import { type Draft, isDraft } from "./tokens/draft";
import {
	isColorToken,
	SIZE_TIERS,
	type SizeTier,
	type Theme,
} from "./tokens/registry";

export const PREVIEW_PATH = "/preview";

export const APPLY_PATH = "/__design-system/apply";

export const PLAYBACK_SPEEDS = [1, 0.5, 0.25] as const;
export type PlaybackSpeed = (typeof PLAYBACK_SPEEDS)[number];

export interface PreviewState {
	page: PreviewPageId;
	draft: Draft;
	theme: Theme;
	sizeTier: SizeTier;
	speed: PlaybackSpeed;
	selectedColor: string;
}

export const INITIAL_PREVIEW = {
	selectedColor: "--color-primary",
	sizeTier: "middle",
	speed: 1,
	theme: "light",
} as const satisfies Omit<PreviewState, "page" | "draft">;

export const MOTION_ACTIONS = ["open", "close", "replay"] as const;
export type MotionAction = (typeof MOTION_ACTIONS)[number];

type ToPreview =
	| { type: "design-system:state"; state: PreviewState }
	| { type: "design-system:motion"; action: MotionAction };

type ToShell =
	| { type: "design-system:ready" }
	| { type: "design-system:select-color"; token: string };

const record = (value: unknown): Record<string, unknown> | undefined =>
	value && typeof value === "object"
		? (value as Record<string, unknown>)
		: undefined;

function isPreviewState(value: unknown): value is PreviewState {
	const data = record(value);
	return (
		!!data &&
		isPreviewPageId(data.page) &&
		(data.theme === "light" || data.theme === "dark") &&
		SIZE_TIERS.some((tier) => tier === data.sizeTier) &&
		PLAYBACK_SPEEDS.some((speed) => speed === data.speed) &&
		isColorToken(data.selectedColor) &&
		isDraft(data.draft)
	);
}

export function isToPreview(value: unknown): value is ToPreview {
	const data = record(value);
	if (data?.type === "design-system:state") return isPreviewState(data.state);
	return (
		data?.type === "design-system:motion" &&
		MOTION_ACTIONS.some((action) => action === data.action)
	);
}

export function isToShell(value: unknown): value is ToShell {
	const data = record(value);
	return (
		data?.type === "design-system:ready" ||
		(data?.type === "design-system:select-color" && isColorToken(data.token))
	);
}

function listen<Message>(
	source: () => Window | null | undefined,
	accepts: (value: unknown) => value is Message,
	handle: (message: Message) => void,
) {
	const receive = (event: MessageEvent) => {
		const from = source();
		if (event.origin !== location.origin || !from || event.source !== from)
			return;
		if (accepts(event.data)) handle(event.data);
	};
	window.addEventListener("message", receive);
	return () => window.removeEventListener("message", receive);
}

export const sendToPreview = (
	frame: Window | null | undefined,
	message: ToPreview,
) => frame?.postMessage(message, location.origin);

export const listenToPreview = (
	frame: () => Window | null | undefined,
	handle: (message: ToShell) => void,
) => listen(frame, isToShell, handle);

export const sendToShell = (message: ToShell) =>
	window.parent.postMessage(message, location.origin);

export const listenToShell = (handle: (message: ToPreview) => void) =>
	listen(() => window.parent, isToPreview, handle);
