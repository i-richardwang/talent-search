import { useHydrated } from "@tanstack/react-router";
import {
	CheckIcon,
	CircleAlertIcon,
	LoaderCircleIcon,
	SparklesIcon,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useEffect, useState } from "react";
import { Accordion } from "#/components/ui/accordion";
import { CopyButton } from "#/components/ui/copy-button";
import { Icon } from "#/components/ui/icon";
import { Text } from "#/components/ui/text";
import { ELAPSED_SHOW_AFTER_MS, lasting, useElapsed } from "../-lib/elapsed";
import { IconCell } from "./icon-cell";

const pad = (n: number) => String(n).padStart(2, "0");

/** 依赖浏览器本地时区，仅在水合后调用。 */
function clockOf(at: number) {
	const d = new Date(at);
	const now = new Date();
	const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
	const md = `${d.getMonth() + 1}月${d.getDate()}日`;
	const text =
		d.toDateString() === now.toDateString()
			? hm
			: d.getFullYear() === now.getFullYear()
				? `${md} ${hm}`
				: `${d.getFullYear()}年${md}`;
	const full = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}:${pad(d.getSeconds())}`;
	return { full, text };
}

export function Elapsed({
	since,
	type,
}: {
	since: number | null;
	type: "tertiary" | "quaternary";
}) {
	const elapsed = useElapsed(since);
	if (elapsed < ELAPSED_SHOW_AFTER_MS) return null;
	return (
		<Text className="shrink-0" type={type}>
			（{lasting(elapsed)}）
		</Text>
	);
}

function Clock({ at }: { at: number }) {
	const hydrated = useHydrated();
	const clock = hydrated ? clockOf(at) : null;
	return (
		<Text
			className="reveal min-h-5 whitespace-nowrap"
			size="xs"
			type="secondary"
		>
			{clock && (
				<time dateTime={new Date(at).toISOString()} title={clock.full}>
					{clock.text}
				</time>
			)}
		</Text>
	);
}

export function Actions({ children }: { children: ReactNode }) {
	return (
		<div className="reveal flex w-fit items-center" role="menubar">
			{children}
		</div>
	);
}

export function StatusCell({
	live,
	failed = false,
}: {
	live: boolean;
	failed?: boolean;
}) {
	if (failed) return <IconCell className="text-error" icon={CircleAlertIcon} />;
	return live ? (
		<IconCell className="text-fg-secondary" icon={LoaderCircleIcon} spin />
	) : (
		<IconCell className="text-success" icon={CheckIcon} />
	);
}

const HEADLINE_DEBOUNCE_MS = 320;

function useDebounced(value: string, live: boolean) {
	const [shown, setShown] = useState(value);
	useEffect(() => {
		if (!live) {
			setShown(value);
			return;
		}
		const timer = setTimeout(() => setShown(value), HEADLINE_DEBOUNCE_MS);
		return () => clearTimeout(timer);
	}, [value, live]);
	return live ? shown : value;
}

export function ChatProcess({
	count,
	current,
	endedAt,
	children,
	live,
	since,
}: {
	count: string;
	current?: string;
	endedAt?: number;
	children: ReactNode;
	live: boolean;
	since: number | null;
}) {
	const [open, setOpen] = useState(live);
	const [openedByHand, setOpenedByHand] = useState(false);
	const [wasLive, setWasLive] = useState(live);
	if (wasLive !== live) {
		setWasLive(live);
		if (wasLive && !openedByHand) setOpen(false);
	}

	const headline = useDebounced(open || !current ? count : current, live);
	const took = endedAt && since !== null ? endedAt - since : 0;
	const title = (
		<span className="flex min-w-0 items-center gap-1.5">
			<StatusCell live={live} />
			{live ? (
				<span className="flex min-h-(--text-base--line-height) min-w-0 items-center gap-1.5">
					<span className="relative min-w-0 overflow-hidden">
						<AnimatePresence initial={false} mode="popLayout">
							<motion.span
								animate={{ opacity: 1, y: 0 }}
								className="flex min-h-(--text-base--line-height) items-center"
								exit={{ opacity: 0, y: -8 }}
								initial={{ opacity: 0, y: 8 }}
								key={headline}
								transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
							>
								<Text ellipsis shiny type="secondary">
									{headline}
								</Text>
							</motion.span>
						</AnimatePresence>
					</span>
					<Elapsed since={since} type="quaternary" />
				</span>
			) : (
				<span className="flex min-w-0 items-center gap-1.5">
					<Text ellipsis type="secondary">
						{count}
					</Text>
					{took >= 1000 && (
						<Text className="shrink-0" type="quaternary">
							{lasting(took)}
						</Text>
					)}
				</span>
			)}
		</span>
	);

	return (
		<Accordion
			items={[
				{
					children: (
						<ol className="flex flex-col gap-2 pt-1 pb-2">{children}</ol>
					),
					key: "process",
					title,
				},
			]}
			onValueChange={(keys) => {
				const next = keys.includes("process");
				if (next) setOpenedByHand(true);
				setOpen(next);
			}}
			value={open ? ["process"] : []}
		/>
	);
}

export function UserBubble({ at, text: said }: { at: number; text: string }) {
	return (
		<div className="group/reveal flex flex-col items-end gap-1 pt-2 pb-1 ps-9">
			<p className="max-w-full whitespace-pre-wrap break-words rounded-lg bg-fill-tertiary px-3 py-2">
				{said}
			</p>
			<div className="reveal flex h-5 items-center gap-1" role="menubar">
				<Clock at={at} />
				<CopyButton content={said} size="small" />
			</div>
		</div>
	);
}
export function AssistantReply({
	at,
	copyText,
	children,
}: {
	at: number;
	copyText?: string;
	children: ReactNode;
}) {
	return (
		<div className="group/reveal flex flex-col gap-2 py-1.5">
			<div className="flex items-center gap-2">
				<span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-fill-secondary text-fg-secondary">
					<Icon icon={SparklesIcon} size="small" />
				</span>
				<Text
					className="whitespace-nowrap"
					size="xs"
					type="secondary"
					weight="medium"
				>
					AI 助手
				</Text>
				<Clock at={at} />
			</div>
			{children}
			{copyText && (
				<Actions>
					<CopyButton content={copyText} size="small" />
				</Actions>
			)}
		</div>
	);
}
