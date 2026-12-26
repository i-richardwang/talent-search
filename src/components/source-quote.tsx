import { CheckIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "#/components/ui/button";
import { contactRanges } from "#/kernel/contact";
import { originalRange, type PiiRange } from "#/kernel/pii-mention";
import { TOUCH_NOTES_MAX } from "#/kernel/touch";

export type Quote = { text: string; focus?: PiiRange };

export function SourceQuote({
	text,
	focus,
	notes = "",
	target,
	onChange,
	disabled,
}: Quote & {
	notes?: string;
	target?: string;
	onChange?: (next: string) => void;
	disabled?: boolean;
}) {
	const [expanded, setExpanded] = useState(false);
	const quote = useRef<HTMLQuoteElement>(null);
	const { normalized, contacts } = useMemo(() => {
		const normalized = text.normalize("NFKC");
		return { normalized, contacts: contactRanges(normalized) };
	}, [text]);
	useEffect(() => {
		const current = quote.current;
		const mark = current?.querySelector("mark");
		if (expanded && current && mark)
			current.scrollTop = mark.offsetTop - current.clientHeight / 2;
	}, [expanded]);

	const content: ReactNode[] = [];
	function prose(start: number, end: number) {
		if (focus && start <= focus.start && focus.end <= end)
			content.push(
				text.slice(start, focus.start),
				<mark
					key="focus"
					className="rounded-sm bg-fill-secondary font-medium text-fg"
				>
					{text.slice(focus.start, focus.end)}
				</mark>,
				text.slice(focus.end, end),
			);
		else content.push(text.slice(start, end));
	}
	let cursor = 0;
	if (expanded && onChange && contacts.length) {
		// 号码留在整条原话的上下文里，由用户判断归属。
		const locate = originalRange(text);
		const includedNotes = notes.normalize("NFKC");
		for (const range of contacts) {
			const span = locate(range);
			if (!span) continue;
			prose(cursor, span.start);
			const contact = normalized.slice(range.start, range.end).trim();
			const included = includedNotes.includes(contact);
			const next = [notes, contact].filter(Boolean).join("\n");
			const action = included
				? "已加入"
				: next.length > TOUCH_NOTES_MAX
					? "备注过长"
					: "加入备注";
			content.push(
				<Button
					key={span.start}
					className="max-w-full"
					size="small"
					type="fill"
					icon={included ? CheckIcon : PlusIcon}
					aria-label={`${contact} ${action}`}
					title={action}
					disabled={disabled || included || next.length > TOUCH_NOTES_MAX}
					onClick={() => onChange(next)}
				>
					<span className="truncate">{text.slice(span.start, span.end)}</span>
				</Button>,
			);
			cursor = span.end;
		}
	}
	prose(cursor, text.length);
	return (
		<details
			className="min-w-0 text-fg-secondary text-xs"
			onToggle={({ currentTarget }) => setExpanded(currentTarget.open)}
		>
			<summary className="w-fit cursor-pointer rounded-sm py-1 hover:text-fg">
				查看完整原话
				{contacts.length ? ` · 含 ${contacts.length} 处联系方式` : ""}
			</summary>
			{onChange && contacts.length > 0 && (
				<p className="mb-1">
					确认归属后，点选联系方式加入{target && `「${target}」的`}备注
				</p>
			)}
			<blockquote
				ref={quote}
				className="relative max-h-40 overflow-y-auto whitespace-pre-wrap break-words border-border-secondary border-s-2 ps-2 leading-relaxed"
			>
				{content}
			</blockquote>
		</details>
	);
}
