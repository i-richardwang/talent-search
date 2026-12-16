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

export function matchesHotkey(event: KeyboardEvent, keys: string): boolean {
	const parts = keys.toLowerCase().split("+");
	const key = parts.at(-1);
	const apple = APPLE.test(navigator.userAgent);
	const mod = parts.includes("mod");
	return (
		event.key.toLowerCase() === key &&
		(apple ? event.metaKey : event.ctrlKey) === mod &&
		(apple ? !event.ctrlKey : !event.metaKey) &&
		event.shiftKey === parts.includes("shift") &&
		event.altKey === parts.includes("alt")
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
