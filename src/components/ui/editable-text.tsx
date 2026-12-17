"use client";

import { PenLineIcon, RotateCcwIcon, SaveIcon } from "lucide-react";
import {
	type FocusEvent,
	type KeyboardEvent,
	useEffect,
	useRef,
	useState,
} from "react";
import { cn } from "#/kernel/utils";
import { ActionIcon } from "./action-icon";
import { Input, type InputSize, TextArea } from "./input";

const SIZE = {
	large: "ui-editable-text-size-large",
	middle: "ui-editable-text-size-middle",
	small: "ui-editable-text-size-small",
} as const;

export function EditableText({
	"aria-label": label,
	maxLength,
	multiline = false,
	onChangeEnd,
	placeholder,
	required = false,
	size = "small",
	value,
}: {
	"aria-label": string;
	maxLength?: number;
	multiline?: boolean;
	/** 仅在值变化时触发；若返回 rejected Promise 则保持编辑态。 */
	onChangeEnd: (value: string) => Promise<void> | void;
	placeholder?: string;
	required?: boolean;
	size?: InputSize;
	value: string;
}) {
	const [editing, setEditing] = useState(false);
	const [input, setInput] = useState(value);
	const [saving, setSaving] = useState(false);
	const editButton = useRef<HTMLButtonElement>(null);
	const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
	const returnFocus = useRef(false);
	const blank = required && !input.trim();

	useEffect(() => {
		if (editing || !returnFocus.current) return;
		returnFocus.current = false;
		editButton.current?.focus();
	}, [editing]);

	function open() {
		setInput(value);
		setEditing(true);
	}

	function close() {
		returnFocus.current = true;
		setEditing(false);
	}

	async function submit() {
		if (saving || blank) return;
		if (input === value) return close();
		setSaving(true);
		try {
			await onChangeEnd(input);
			close();
		} catch {
			// 保存期间按钮被禁用会导致焦点丢失，失败后将焦点归还输入框。
			field.current?.focus();
		} finally {
			setSaving(false);
		}
	}

	const root = cn(
		"ui-editable-text",
		SIZE[size],
		multiline && "ui-editable-text-multiline",
	);

	if (!editing) {
		return (
			<div className={root}>
				<span
					className={cn(
						"ui-editable-text-value",
						!value && "ui-editable-text-placeholder",
					)}
				>
					{value || placeholder}
				</span>
				<ActionIcon
					className="ui-editable-text-edit"
					icon={PenLineIcon}
					onClick={open}
					ref={editButton}
					size="small"
					title={`编辑${label}`}
				/>
			</div>
		);
	}

	const actions = input !== value && (
		<span className="ui-editable-text-actions">
			<ActionIcon
				disabled={saving}
				icon={RotateCcwIcon}
				onClick={() => setInput(value)}
				size="small"
				title="重置"
			/>
			<ActionIcon
				disabled={saving || blank}
				icon={SaveIcon}
				onClick={submit}
				size="small"
				title="保存"
				variant="filled"
			/>
		</span>
	);

	const props = {
		"aria-label": label,
		"aria-required": required || undefined,
		autoFocus: true,
		maxLength,
		onChange: (e: { target: { value: string } }) => setInput(e.target.value),
		onFocus: (e: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
			const end = e.currentTarget.value.length;
			e.currentTarget.setSelectionRange(end, end);
		},
		onKeyDown: (e: KeyboardEvent) => {
			if (e.nativeEvent.isComposing) return;
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				close();
			} else if (e.key === "Enter" && !e.shiftKey) {
				e.preventDefault();
				void submit();
			}
		},
		placeholder,
		readOnly: saving,
		ref: field,
		size,
		value: input,
		variant: "borderless" as const,
	};

	return (
		<div className={root}>
			{multiline ? (
				<>
					<TextArea {...props} className="ui-editable-text-input" />
					{actions}
				</>
			) : (
				<Input
					{...props}
					className="ui-editable-text-input"
					suffix={actions || undefined}
				/>
			)}
		</div>
	);
}
