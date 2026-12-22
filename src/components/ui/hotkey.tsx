import {
	ArrowBigUpIcon,
	ArrowDownIcon,
	ArrowLeftIcon,
	ArrowRightIcon,
	ArrowRightToLineIcon,
	ArrowUpIcon,
	ChevronUpIcon,
	Command,
	CornerDownLeftIcon,
	Delete,
	Grid2x2Icon,
	Option,
	SpaceIcon,
} from "lucide-react";
import { type ReactNode, useMemo, useSyncExternalStore } from "react";
import { cn } from "#/kernel/utils";
import { Center, Flexbox } from "./flex";
import { Icon } from "./icon";

interface HotkeyProps {
	className?: string;
	compact?: boolean;
	keys: string;
	size?: "middle" | "large";
	variant?: "filled" | "borderless";
}

const APPLE = /mac|iphone|ipod|ipad|ios/i;

const subscribeNothing = () => () => {};

// SSR 阶段回退为 false，保证水合首帧一致。
function useIsAppleDevice() {
	return useSyncExternalStore(
		subscribeNothing,
		() => APPLE.test(navigator.userAgent),
		() => false,
	);
}

const MODIFIER_ORDER = ["ctrl", "control", "meta", "mod", "alt", "shift"];

const modifierRank = (key: string) => {
	const rank = MODIFIER_ORDER.indexOf(key.toLowerCase());
	return rank === -1 ? MODIFIER_ORDER.length : rank;
};

const splitKeys = (keys: string) =>
	keys.split("+").sort((a, b) => modifierRank(a) - modifierRank(b));

const mappingKey = (isAppleDevice: boolean): Record<string, ReactNode> => ({
	alt: isAppleDevice ? <Icon icon={Option} size={{ size: "0.95em" }} /> : "Alt",
	backspace: isAppleDevice ? <Icon icon={Delete} /> : "Backspace",
	control: isAppleDevice ? <Icon icon={ChevronUpIcon} /> : "Ctrl",
	ctrl: isAppleDevice ? <Icon icon={ChevronUpIcon} /> : "Ctrl",
	down: <Icon icon={ArrowDownIcon} />,
	enter: isAppleDevice ? <Icon icon={CornerDownLeftIcon} /> : "Enter",
	left: <Icon icon={ArrowLeftIcon} />,
	meta: isAppleDevice ? (
		<Icon icon={Command} size={{ size: "0.95em" }} />
	) : (
		<Icon icon={Grid2x2Icon} />
	),
	mod: isAppleDevice ? (
		<Icon icon={Command} size={{ size: "0.95em" }} />
	) : (
		"Ctrl"
	),
	right: <Icon icon={ArrowRightIcon} />,
	shift: isAppleDevice ? (
		<Icon icon={ArrowBigUpIcon} size={{ size: "1.15em" }} />
	) : (
		"Shift"
	),
	space: <Icon icon={SpaceIcon} />,
	tab: isAppleDevice ? <Icon icon={ArrowRightToLineIcon} /> : "Tab",
	up: <Icon icon={ArrowUpIcon} />,
});

const startCase = (str: string): string =>
	str.replace(/^./, (s) => s.toUpperCase());

const EVENT_KEY: Record<string, string> = {
	down: "arrowdown",
	esc: "escape",
	left: "arrowleft",
	right: "arrowright",
	space: " ",
	up: "arrowup",
};

/** keys 与 Hotkey 展示用的写法一致，如 mod+k、up、?；输入法组字与已被处理过的按键不算。 */
export function matchesHotkey(event: KeyboardEvent, keys: string): boolean {
	if (event.defaultPrevented || event.isComposing || event.key === "Process")
		return false;
	const parts = keys.toLowerCase().split("+");
	const key = parts.at(-1) ?? "";
	const pressed =
		// 方括号按键位认：换了键盘布局或输入法，这个键给出的字符会变。
		key === "["
			? event.code === "BracketLeft"
			: event.key.toLowerCase() === (EVENT_KEY[key] ?? key);
	const apple = APPLE.test(navigator.userAgent);
	// 单个符号键可能要按着 Shift 才打得出来（如 ?），不看 Shift。
	const symbol = parts.length === 1 && /^[^a-z0-9]$/.test(key);
	return (
		pressed &&
		(apple ? event.metaKey : event.ctrlKey) === parts.includes("mod") &&
		(apple ? !event.ctrlKey : !event.metaKey) &&
		(symbol || event.shiftKey === parts.includes("shift")) &&
		event.altKey === parts.includes("alt")
	);
}

/** 焦点在能打字或选择的控件里：单键快捷键要让给它。 */
export function isEditableTarget(target: EventTarget | null): boolean {
	return (
		target instanceof HTMLElement &&
		(target.tagName === "INPUT" ||
			target.tagName === "TEXTAREA" ||
			target.tagName === "SELECT" ||
			target.isContentEditable)
	);
}

export function Hotkey({
	className,
	compact,
	keys,
	size = "middle",
	variant = "filled",
}: HotkeyProps) {
	const keysGroup = useMemo(() => splitKeys(keys), [keys]);
	const isAppleDevice = useIsAppleDevice();
	const mapping = useMemo(() => mappingKey(isAppleDevice), [isAppleDevice]);
	const isBorderless = variant === "borderless";
	const large = size === "large";
	const kbdClassName = cn(
		"ui-hotkey",
		`ui-hotkey-${variant}`,
		large && "ui-hotkey-large",
	);

	return (
		<Flexbox
			align="center"
			as="span"
			className={cn(large && "ui-hotkey-group-large", className)}
			gap={isBorderless ? 6 : large ? 4 : 2}
			horizontal
		>
			{compact || isBorderless ? (
				<Center as="kbd" className={kbdClassName} gap={6} horizontal>
					{keysGroup.map((key, index) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: 同一个键名可以出现两次，位置就是身份
						<span key={index}>{mapping[key] ?? startCase(key)}</span>
					))}
				</Center>
			) : (
				keysGroup.map((key, index) => (
					<Center
						as="kbd"
						className={kbdClassName}
						// biome-ignore lint/suspicious/noArrayIndexKey: 同一个键名可以出现两次，位置就是身份
						key={index}
					>
						{mapping[key] ?? startCase(key)}
					</Center>
				))
			)}
		</Flexbox>
	);
}
