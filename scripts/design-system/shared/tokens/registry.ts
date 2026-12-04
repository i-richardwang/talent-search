import type { ComponentProps } from "react";
import type { ActionIcon } from "#/components/ui/action-icon";
import type { ButtonProps } from "#/components/ui/button";
import type { InputSize } from "#/components/ui/input";
import type { Tag } from "#/components/ui/tag";
import { requirePage } from "../catalog";

export type Theme = "light" | "dark";
export type Scope = Theme | "shared";

export const THEMES = ["light", "dark"] as const;
export const SCOPE_LABEL: Record<Scope, string> = {
	dark: "深色",
	light: "浅色",
	shared: "共用",
};

interface ColorGroup {
	id: string;
	title: string;
	tokens: [key: string, label: string][];
}

export const COLOR_GROUPS: ColorGroup[] = [
	{
		id: "surfaces",
		title: "底与容器",
		tokens: [
			["--color-canvas", "页面底色"],
			["--color-container", "容器底色"],
			["--color-elevated", "浮层底色"],
			["--color-mask-drawer", "抽屉遮罩"],
			["--color-shadow", "阴影色"],
		],
	},
	{
		id: "content",
		title: "文字与图标",
		tokens: [
			["--color-fg", "正文"],
			["--color-fg-secondary", "次要文字"],
			["--color-fg-tertiary", "辅助文字"],
			["--color-fg-quaternary", "禁用与占位"],
		],
	},
	{
		id: "fills",
		title: "填充",
		tokens: [
			["--color-fill", "一级填充"],
			["--color-fill-secondary", "二级填充"],
			["--color-fill-tertiary", "三级填充"],
			["--color-fill-quaternary", "四级填充"],
		],
	},
	{
		id: "lines",
		title: "描边",
		tokens: [
			["--color-border", "边框"],
			["--color-border-secondary", "分隔线"],
			["--color-divider", "细分隔线"],
			["--color-ring", "浮层外沿"],
			["--color-selection", "选中文字底色"],
		],
	},
	{
		id: "primary",
		title: "主色",
		tokens: [
			["--color-primary", "主色"],
			["--color-primary-hover", "主色悬停"],
			["--color-primary-active", "主色按下"],
			["--color-primary-bg", "主色浅底"],
			["--color-primary-bg-hover", "主色浅底悬停"],
			["--color-primary-border", "主色边框"],
		],
	},
	{
		id: "status",
		title: "状态色",
		tokens: [
			["--color-success", "成功"],
			["--color-success-fill-tertiary", "成功三级填充"],
			["--color-warning", "警告"],
			["--color-warning-fill-tertiary", "警告三级填充"],
			["--color-error", "错误"],
			["--color-error-hover", "错误悬停"],
			["--color-error-active", "错误按下"],
			["--color-error-bg", "错误浅底"],
			["--color-error-bg-hover", "错误浅底悬停"],
			["--color-error-fill-tertiary", "错误三级填充"],
			["--color-info", "信息"],
			["--color-info-hover", "信息悬停"],
			["--color-info-active", "信息按下"],
			["--color-info-fill-tertiary", "信息三级填充"],
		],
	},
];

export const COLOR_TOKENS = COLOR_GROUPS.flatMap((group) => group.tokens);
const COLOR_LABEL = new Map(COLOR_TOKENS);
export const isColorToken = (key: unknown): key is string =>
	typeof key === "string" && COLOR_LABEL.has(key);

export const SHADOW_TOKENS: { key: string; label: string; use: string }[] = [
	{ key: "--elevation-sm", label: "小投影", use: "提示气泡、选项卡的指示块" },
	{ key: "--elevation-md", label: "中投影", use: "下拉菜单、弹出层" },
	{ key: "--elevation-lg", label: "大投影", use: "对话框" },
	{
		key: "--elevation-chat-input",
		label: "输入托盘投影",
		use: "输入托盘底下一层短投影",
	},
	{
		key: "--elevation-chat-input-large",
		label: "大号输入托盘投影",
		use: "首页 large 输入托盘底下一层较远的投影",
	},
	{
		key: "--elevation-edge",
		label: "描边投影",
		use: "贴着描边的一层细投影：工具栏与带 shadow 的 Block",
	},
	{
		key: "--elevation-drawer-left",
		label: "左侧抽屉投影",
		use: "贴左边的抽屉面板朝内容一侧投的影",
	},
	{
		key: "--elevation-drawer-right",
		label: "右侧抽屉投影",
		use: "贴右边的抽屉面板朝内容一侧投的影",
	},
	{
		key: "--elevation-switch-track",
		label: "开关轨道",
		use: "菜单里开关关着时轨道的内凹",
	},
	{
		key: "--elevation-switch-track-checked",
		label: "开关轨道（开）",
		use: "菜单里开关开着时轨道的内凹",
	},
	{
		key: "--elevation-switch-thumb",
		label: "开关滑块",
		use: "菜单里开关滑块的浮起",
	},
	{
		key: "--elevation-switch-thumb-hover",
		label: "开关滑块（悬停）",
		use: "指针停在开关上时滑块的浮起",
	},
];

export type SizeTier = "small" | "middle" | "large";
export const SIZE_TIERS: SizeTier[] = ["small", "middle", "large"];
export const TIER_LABEL: Record<SizeTier, string> = {
	large: "大",
	middle: "中",
	small: "小",
};

type TiersOf<Size> = Extract<NonNullable<Size>, SizeTier>;

const tiersOf =
	<Size>() =>
	<const Tiers extends readonly TiersOf<Size>[]>(
		tiers: Tiers &
			([TiersOf<Size>] extends [Tiers[number]] ? unknown : "少列了档"),
	) =>
		tiers;

export const COMPONENT_TIERS = {
	"action-icon": tiersOf<ComponentProps<typeof ActionIcon>["size"]>()([
		"small",
		"middle",
	]),
	button: tiersOf<ButtonProps["size"]>()(["small", "middle", "large"]),
	input: tiersOf<InputSize>()(["small", "middle", "large"]),
	table: tiersOf<never>()([]),
	tabs: tiersOf<never>()([]),
	tag: tiersOf<ComponentProps<typeof Tag>["size"]>()(["small", "middle"]),
};

export type ComponentSizing = keyof typeof COMPONENT_TIERS;
export type TierOf<G extends ComponentSizing> =
	(typeof COMPONENT_TIERS)[G][number];

export function componentLabel(group: ComponentSizing): string {
	return requirePage(`components/${group}`).title;
}

type NumericUnit = "px" | "rem" | "ms";

export interface NumericToken {
	key: string;
	label: string;
	group: "radius" | "type" | "layout" | "motion" | ComponentSizing;
	symbol: string;
	/** min/max/step 使用编辑单位（rem 令牌按 16px 换算为 px，其余同 unit）。 */
	min: number;
	max: number;
	step: number;
	unit: NumericUnit;
	size?: SizeTier;
	overlays?: readonly Overlay[];
}

export const editUnit = (token: NumericToken) =>
	token.unit === "ms" ? "ms" : "px";

export function parseNumeric(
	token: NumericToken,
	raw: string,
): number | undefined {
	const match = new RegExp(`^(\\d*\\.?\\d+)${token.unit}$`).exec(raw.trim());
	if (!match) return undefined;
	const value = Number(match[1]);
	return token.unit === "rem" ? value * 16 : value;
}

export function numericValue(token: NumericToken, raw: string): number {
	const value = parseNumeric(token, raw);
	if (value === undefined)
		throw new Error(`${token.key} 的值 ${raw} 不是 ${token.unit}`);
	return value;
}

export function formatNumeric(token: NumericToken, value: number): string {
	return token.unit === "rem"
		? `${Number((value / 16).toFixed(4))}rem`
		: `${value}${token.unit}`;
}

const rem = (
	key: string,
	label: string,
	group: "radius" | "type" | "layout",
	min: number,
	max: number,
): NumericToken => ({
	group,
	key,
	label,
	max,
	min,
	step: 1,
	symbol:
		group === "radius"
			? "⌜"
			: key.endsWith("height")
				? "↕"
				: group === "layout"
					? "↔"
					: "T",
	unit: "rem",
});

type Part = [
	name: string,
	label: string,
	symbol: string,
	min: number,
	max: number,
];

const tiered = (group: ComponentSizing, parts: Part[]): NumericToken[] =>
	COMPONENT_TIERS[group].flatMap((size) =>
		parts.map(([name, label, symbol, min, max]) => ({
			group,
			key: `--${group}-${name}-${size}`,
			label,
			max,
			min,
			size,
			step: 1,
			symbol,
			unit: "px" as const,
		})),
	);

const HEIGHT: Part = ["height", "高度", "H", 16, 56];
const PADDING: Part = ["padding", "水平内边距", "↔", 0, 32];
const FONT_SIZE: Part = ["font-size", "字号", "T", 10, 20];

export type Overlay = "modal" | "drawer";

const duration = (
	key: string,
	label: string,
	symbol: string,
	overlays: readonly Overlay[],
): NumericToken => ({
	group: "motion",
	key,
	label,
	max: 2000,
	min: 0,
	overlays,
	step: 10,
	symbol,
	unit: "ms",
});

export const NUMERIC_TOKENS: NumericToken[] = [
	rem("--radius-xs", "特小圆角", "radius", 0, 12),
	rem("--radius-sm", "小圆角", "radius", 0, 16),
	rem("--radius-md", "基础圆角", "radius", 0, 20),
	rem("--radius-lg", "大圆角", "radius", 0, 28),
	rem("--radius-xl", "特大圆角", "radius", 0, 40),
	rem("--text-xs", "小号字", "type", 10, 14),
	rem("--text-xs--line-height", "小号字行高", "type", 14, 26),
	rem("--text-sm", "控件字", "type", 11, 15),
	rem("--text-sm--line-height", "控件字行高", "type", 14, 26),
	rem("--text-base", "正文", "type", 12, 18),
	rem("--text-base--line-height", "正文行高", "type", 16, 30),
	rem("--text-lg", "大号字", "type", 14, 20),
	rem("--text-lg--line-height", "大号字行高", "type", 18, 32),
	rem("--text-xl", "小标题", "type", 16, 28),
	rem("--text-xl--line-height", "小标题行高", "type", 20, 36),
	rem("--text-2xl", "标题", "type", 18, 32),
	rem("--text-2xl--line-height", "标题行高", "type", 24, 40),
	rem("--text-auth-title", "登录标题", "type", 24, 36),
	rem("--text-auth-title--line-height", "登录标题行高", "type", 32, 48),
	rem("--text-auth-description", "登录说明", "type", 16, 20),
	rem("--text-auth-description--line-height", "登录说明行高", "type", 20, 32),
	rem("--container-page", "版心", "layout", 576, 960),
	rem("--container-home", "首页那一列", "layout", 576, 960),
	rem("--container-auth", "登录表单", "layout", 320, 560),
	rem("--container-nav", "导航栏", "layout", 200, 360),
	rem("--container-detail", "抽屉", "layout", 320, 640),
	rem("--container-detail-wide", "宽抽屉", "layout", 320, 704),
	rem("--container-log", "日志抽屉", "layout", 480, 960),
	rem("--container-admin", "管理页内容列", "layout", 768, 1280),
	rem("--container-profile", "完整档案", "layout", 960, 1440),
	rem("--container-profile-aside", "完整档案右栏", "layout", 280, 448),
	rem("--nav-header-height", "页头高度", "layout", 36, 56),
	rem("--nav-header-action-size", "页头按钮", "layout", 24, 36),
	duration("--duration-modal-enter", "对话框进场", "↦", ["modal"]),
	duration("--duration-modal-exit", "对话框退场", "↤", ["modal"]),
	duration("--duration-drawer-enter", "抽屉进场", "↦", ["drawer"]),
	duration("--duration-drawer-exit", "抽屉退场", "↤", ["drawer"]),
	duration("--duration-backdrop", "遮罩淡入淡出", "◐", ["modal", "drawer"]),
	duration("--duration-panel-fold", "面板展开收起", "⇔", []),
	...tiered("button", [HEIGHT, PADDING, FONT_SIZE]),
	{
		group: "button",
		key: "--button-gap",
		label: "图文间距",
		max: 16,
		min: 0,
		step: 1,
		symbol: "⋮",
		unit: "px",
	},
	...tiered("action-icon", [["size", "方块边长", "□", 16, 64]]),
	...tiered("input", [HEIGHT, PADDING, FONT_SIZE]),
	{
		group: "tabs",
		key: "--tabs-padding",
		label: "水平内边距",
		max: 24,
		min: 0,
		step: 1,
		symbol: "↔",
		unit: "px",
	},
	{
		group: "tabs",
		key: "--tabs-font-size",
		label: "字号",
		max: 20,
		min: 10,
		step: 1,
		symbol: "A",
		unit: "px",
	},
	...tiered("tag", [
		["height", "高度", "H", 14, 40],
		["padding", "水平内边距", "↔", 0, 24],
	]),
	{
		group: "table",
		key: "--table-padding-block",
		label: "单元格纵向内边距",
		max: 32,
		min: 0,
		step: 1,
		symbol: "↕",
		unit: "px",
	},
	{
		group: "table",
		key: "--table-padding-inline",
		label: "单元格横向内边距",
		max: 32,
		min: 0,
		step: 1,
		symbol: "↔",
		unit: "px",
	},
	{
		group: "table",
		key: "--table-padding-edge",
		label: "首尾两列离外框",
		max: 32,
		min: 0,
		step: 1,
		symbol: "⇤",
		unit: "px",
	},
];

export const numericToken = (key: string): NumericToken | undefined =>
	NUMERIC_TOKENS.find((token) => token.key === key);

export const numericTokens = (group: NumericToken["group"]) =>
	NUMERIC_TOKENS.filter((token) => token.group === group);

export interface EasingToken {
	key: string;
	label: string;
	overlays: readonly Overlay[];
}

export const EASING_TOKENS: EasingToken[] = [
	{ key: "--ease-out", label: "状态过渡", overlays: [] },
	{ key: "--ease-soft", label: "进场与按压", overlays: ["modal", "drawer"] },
	{ key: "--ease-accelerate", label: "退场", overlays: ["modal", "drawer"] },
	{ key: "--ease-snap", label: "小件出现", overlays: [] },
];

export const EASINGS: [value: string, label: string][] = [
	["cubic-bezier(0.215, 0.61, 0.355, 1)", "缓出"],
	["cubic-bezier(0.32, 0.72, 0, 1)", "柔和"],
	["cubic-bezier(0.4, 0, 1, 1)", "加速"],
	["cubic-bezier(0.22, 1, 0.36, 1)", "急停"],
	["linear", "线性"],
];

export type MotionScope = Overlay | "all";

export function motionTokens(scope: MotionScope) {
	const shown = (overlays: readonly Overlay[] = []) =>
		scope === "all" || overlays.includes(scope);
	return {
		durations: numericTokens("motion").filter((token) => shown(token.overlays)),
		easings: EASING_TOKENS.filter((token) => shown(token.overlays)),
	};
}

export function isSharedValue(key: string, raw: string): boolean {
	if (EASING_TOKENS.some((token) => token.key === key))
		return EASINGS.some(([easing]) => easing === raw);
	const token = numericToken(key);
	if (!token) return false;
	const value = parseNumeric(token, raw);
	return value !== undefined && value >= token.min && value <= token.max;
}

function numericLabel(token: NumericToken): string {
	if (
		token.group === "radius" ||
		token.group === "type" ||
		token.group === "layout" ||
		token.group === "motion"
	)
		return token.label;
	const component = componentLabel(token.group);
	return token.size
		? `${TIER_LABEL[token.size]}号${component}${token.label}`
		: `${component}${token.label}`;
}

export function tokenLabel(key: string): string {
	const numeric = numericToken(key);
	return (
		COLOR_LABEL.get(key) ??
		(numeric && numericLabel(numeric)) ??
		EASING_TOKENS.find((token) => token.key === key)?.label ??
		key
	);
}
