"use client";

import { PenLineIcon, RotateCcwIcon, SaveIcon } from "lucide-react";
import {
	type FocusEvent,
	type KeyboardEvent,
	useEffect,
	useRef,
	useState,
} from "react";
import { cn } from "#/lib/utils";
import { ActionIcon } from "./action-icon";
import { Input, type InputSize, TextArea } from "./input";

/*
 * 就地改一段字，照 lobe-ui 的 EditableText：平时是字和一枚铅笔，点铅笔换成输入框。
 * 改过之后框尾出现重置和保存，回车保存，Esc 放弃；离开输入框既不保存也不收起。
 * 没存上时字和焦点都留在输入框里，可以接着改、再按回车，或者 Esc 放弃。
 * 字号和高度跟着 `size` 走，与同一档的 Input 一致，所以换成输入框时字不跳。
 * 多行时 Shift+Enter 换行。
 */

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
	/** 这段字是什么，例如「清单名称」；铅笔的提示写成「编辑清单名称」。 */
	"aria-label": string;
	maxLength?: number;
	multiline?: boolean;
	/**
	 * 改过才调用；返回 Promise 时等它完成再收起。没存上就 reject，组件留在输入框里，
	 * 提示由调用处给。
	 */
	onChangeEnd: (value: string) => Promise<void> | void;
	placeholder?: string;
	/** 不能存空：只剩空白时保存不可用，回车不提交。 */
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
			// 点保存时焦点在按钮上，保存期间按钮停用会把焦点丢掉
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
