"use client";

import { CheckIcon, PencilLineIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "#/lib/utils";
import { ActionIcon } from "./action-icon";
import { Button } from "./button";
import { Icon } from "./icon";
import { Input, type InputSize, TextArea } from "./input";

export function InlineEdit({
	value,
	placeholder = "点击填写",
	ariaLabel,
	multiline = false,
	size = "middle",
	maxLength,
	allowEmpty = false,
	disabled = false,
	className,
	textClassName,
	onSave,
}: {
	value: string;
	placeholder?: string;
	ariaLabel: string;
	multiline?: boolean;
	size?: InputSize;
	maxLength?: number;
	allowEmpty?: boolean;
	disabled?: boolean;
	className?: string;
	textClassName?: string;
	onSave: (next: string) => Promise<void> | void;
}) {
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(value);
	const [saving, setSaving] = useState(false);

	async function commit() {
		const trimmed = draft.trim();
		if (!allowEmpty && !trimmed) {
			setDraft(value);
			setEditing(false);
			return;
		}
		if (trimmed === value.trim()) {
			setEditing(false);
			return;
		}
		setSaving(true);
		try {
			await onSave(trimmed);
			setEditing(false);
		} finally {
			setSaving(false);
		}
	}

	function cancel() {
		setDraft(value);
		setEditing(false);
	}

	if (disabled) {
		return (
			<span
				className={cn(textClassName, !value && "ui-inline-edit-placeholder")}
			>
				{value || placeholder}
			</span>
		);
	}

	if (!editing) {
		return (
			<button
				aria-label={ariaLabel}
				className={cn("ui-inline-edit-trigger", className)}
				onClick={() => {
					setDraft(value);
					setEditing(true);
				}}
				type="button"
			>
				<span
					className={cn(
						"min-w-0",
						multiline ? "whitespace-pre-wrap break-words" : "truncate",
						textClassName,
						!value && "ui-inline-edit-placeholder",
					)}
				>
					{value || placeholder}
				</span>
				<Icon className="ui-inline-edit-icon" icon={PencilLineIcon} size={14} />
			</button>
		);
	}

	if (multiline) {
		return (
			<div
				className={cn(
					"ui-inline-edit-editor ui-inline-edit-editor-multiline",
					className,
				)}
			>
				<TextArea
					aria-label={ariaLabel}
					autoFocus
					disabled={saving}
					maxLength={maxLength}
					onChange={(e) => setDraft(e.target.value)}
					onFocus={(e) => {
						const len = e.currentTarget.value.length;
						e.currentTarget.setSelectionRange(len, len);
					}}
					onKeyDown={(e) => {
						if (e.nativeEvent.isComposing) return;
						if (e.key === "Escape") {
							e.preventDefault();
							cancel();
						} else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
							e.preventDefault();
							void commit();
						}
					}}
					placeholder={placeholder}
					rows={3}
					size={size}
					value={draft}
				/>
				<div className="flex items-center justify-end gap-2">
					<Button disabled={saving} onClick={cancel} size="small" type="text">
						取消
					</Button>
					<Button
						disabled={saving || (!allowEmpty && !draft.trim())}
						loading={saving}
						onClick={() => void commit()}
						size="small"
						type="primary"
					>
						保存
					</Button>
				</div>
			</div>
		);
	}

	return (
		<div className={cn("ui-inline-edit-editor", className)}>
			<Input
				aria-label={ariaLabel}
				autoFocus
				className="min-w-48 flex-1"
				disabled={saving}
				maxLength={maxLength}
				onBlur={() => {
					if (!saving) void commit();
				}}
				onChange={(e) => setDraft(e.target.value)}
				onFocus={(e) => {
					const len = e.currentTarget.value.length;
					e.currentTarget.setSelectionRange(len, len);
				}}
				onKeyDown={(e) => {
					if (e.nativeEvent.isComposing) return;
					if (e.key === "Escape") {
						e.preventDefault();
						cancel();
					} else if (e.key === "Enter") {
						e.preventDefault();
						void commit();
					}
				}}
				placeholder={placeholder}
				size={size}
				value={draft}
			/>
			<ActionIcon
				disabled={saving || (!allowEmpty && !draft.trim())}
				icon={CheckIcon}
				onClick={() => void commit()}
				onMouseDown={(e) => e.preventDefault()}
				size="small"
				title="保存"
			/>
			<ActionIcon
				disabled={saving}
				icon={XIcon}
				onClick={cancel}
				onMouseDown={(e) => e.preventDefault()}
				size="small"
				title="取消"
			/>
		</div>
	);
}
