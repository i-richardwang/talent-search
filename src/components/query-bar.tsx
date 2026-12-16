import type { ReactNode, Ref } from "react";
import { useEffect, useImperativeHandle, useRef, useState } from "react";
import type { QueryInput } from "#/capabilities/search/spec";
import {
	ChatInput,
	ChatInputArea,
	ChatInputBar,
	ChatInputSend,
} from "#/components/ui/chat-input";
import { Hotkey } from "#/components/ui/hotkey";

export type QueryBarHandle = {
	fill: (text: string) => void;
	focus: () => void;
};

export function QueryBar({
	onQuery,
	ref,
	placeholder,
	size = "middle",
	left,
	autoFocus = false,
	waiting = false,
	focusKey,
}: {
	onQuery: (input: QueryInput) => boolean | Promise<boolean>;
	ref?: Ref<QueryBarHandle>;
	placeholder: string;
	size?: "middle" | "large";
	left?: ReactNode;
	autoFocus?: boolean;
	waiting?: boolean;
	focusKey?: string;
}) {
	const [draft, setDraft] = useState("");
	// 异步提交完成时需读取最新输入值，避免闭包中的旧 state 覆盖用户新输入
	const draftRef = useRef("");
	const [busy, setBusy] = useState(false);
	const [focused, setFocused] = useState(false);
	const inputRef = useRef<HTMLTextAreaElement>(null);
	const formRef = useRef<HTMLFormElement>(null);

	useEffect(() => {
		if (autoFocus) inputRef.current?.focus();
	}, [autoFocus]);

	useImperativeHandle(ref, () => ({
		fill: (text) => {
			draftRef.current = text;
			setDraft(text);
			inputRef.current?.focus();
		},
		focus: () => inputRef.current?.focus(),
	}));

	const write = (text: string) => {
		draftRef.current = text;
		setDraft(text);
	};

	return (
		<form
			onSubmit={async (e) => {
				e.preventDefault();
				const q = draft.trim();
				if (!q || busy || waiting) return;
				setBusy(true);
				try {
					const ok = await onQuery({ kind: "sentence", text: q });
					if (ok && draftRef.current.trim() === q) write("");
				} finally {
					setBusy(false);
				}
			}}
			ref={formRef}
		>
			<ChatInput size={size}>
				<ChatInputArea
					aria-label="描述需求"
					onBlur={() => setFocused(false)}
					onChange={(e) => write(e.target.value)}
					onKeyDown={(e) => {
						if (e.key !== "Enter" || e.shiftKey) return;
						if (e.nativeEvent.isComposing) return;
						e.preventDefault();
						formRef.current?.requestSubmit();
					}}
					onFocus={() => setFocused(true)}
					hint={
						size === "middle" &&
						(focusKey && !focused ? (
							<span className="inline-flex items-center">
								按<Hotkey keys={focusKey} variant="borderless" />
								开始输入
							</span>
						) : (
							<span className="inline-flex items-center">
								按<Hotkey keys="shift+enter" variant="borderless" />
								换行
							</span>
						))
					}
					placeholder={placeholder}
					ref={inputRef}
					value={draft}
				/>
				<ChatInputBar
					left={left}
					right={
						<ChatInputSend
							aria-label="搜索"
							disabled={draft.trim() === "" || waiting}
							loading={busy}
						/>
					}
				/>
			</ChatInput>
		</form>
	);
}
