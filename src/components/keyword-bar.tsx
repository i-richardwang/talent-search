import {
	BuildingComplexIcon,
	CheckIcon,
	ClockIcon,
	FactoryIcon,
	GraduationCapIcon,
	LoaderCircle,
	type LucideIcon,
	NetworkIcon,
} from "lucide-react";
import {
	type ClipboardEvent,
	type ReactNode,
	type Ref,
	useEffect,
	useImperativeHandle,
	useRef,
	useState,
	useTransition,
} from "react";
import {
	AutoComplete,
	type AutoCompleteOption,
} from "#/components/ui/auto-complete";
import {
	ChatInput,
	ChatInputAction,
	ChatInputBar,
	ChatInputBody,
	ChatInputPlaceholder,
	ChatInputSend,
} from "#/components/ui/chat-input";
import {
	DropdownMenuHeader,
	DropdownMenuItemContent,
	DropdownMenuItemIcon,
	DropdownMenuItemLabel,
	DropdownMenuPopup,
	DropdownMenuPortal,
	DropdownMenuPositioner,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItemIndicator,
	DropdownMenuRadioItemPrimitive,
	DropdownMenuRoot,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Hotkey } from "#/components/ui/hotkey";
import { Icon } from "#/components/ui/icon";
import { Popover } from "#/components/ui/popover";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { dots } from "#/kernel/format";
import {
	addDraft,
	addKeyword,
	applyDrafts,
	conditionsOfKeywords,
	type Draft,
	fullText,
	KEYWORD_FIELDS,
	KEYWORD_LABEL,
	type KeywordField,
	type Keywords,
	keywordLimit,
	NO_KEYWORDS,
	separated,
	splitKeywords,
} from "#/kernel/search/keywords";
import { CONDITION_MAX, type QueryCondition } from "#/kernel/search/query";
import type { Suggestion } from "#/kernel/search/result";
import { cn } from "#/kernel/utils";
import { suggestTerms } from "#/surfaces/rpc/search-functions";

export type KeywordBarHandle = {
	focus: () => void;
};

type NamedField = Exclude<KeywordField, "what">;

const NAMED_FIELDS = KEYWORD_FIELDS.filter(
	(field): field is NamedField => field !== "what",
);

/** 行业只从建议里选，不给「照写的加」。 */
const AS_TYPED: Record<KeywordField, string | null> = {
	what: "直接搜索",
	company: "名称包含",
	industry: null,
	department: "名称包含",
	school: "名称包含",
};

const NAME_ICON: Record<NamedField, LucideIcon> = {
	company: BuildingComplexIcon,
	industry: FactoryIcon,
	department: NetworkIcon,
	school: GraduationCapIcon,
};

const YEAR_STEPS = [1, 2, 3, 5, 10];
const EMPTY: Draft = { text: "" };
const EMPTY_DRAFTS: Record<KeywordField, Draft> = {
	what: EMPTY,
	company: EMPTY,
	industry: EMPTY,
	department: EMPTY,
	school: EMPTY,
};

const monthsOf = (years: number | null) =>
	years != null && years > 0 ? Math.round(years * 12) : null;

/** 一个框要用到的全部：填好的词、正在写的字，以及它们怎么变。 */
type Entry = {
	field: KeywordField;
	/** 各类已经填好的词，不含这一框正在写的。 */
	keywords: Keywords;
	room: number;
	draft: Draft;
	onValuesChange: (field: KeywordField, values: string[]) => void;
	onTyped: (text: string) => void;
	/** text 是照着哪几个字给的建议；字已经改了就不算数。 */
	onOffered: (text: string, offered: readonly Suggestion[]) => void;
};

export function KeywordBar({
	room = CONDITION_MAX,
	onSearch,
	size = "middle",
	left,
	autoFocus = false,
	ref,
}: {
	/** 还能再加几条条件。 */
	room?: number;
	onSearch: (conditions: QueryCondition[]) => boolean | Promise<boolean>;
	size?: "middle" | "large";
	left?: ReactNode;
	autoFocus?: boolean;
	ref?: Ref<KeywordBarHandle>;
}) {
	const [picked, setPicked] = useState<Keywords>(NO_KEYWORDS);
	const [drafts, setDrafts] = useState(EMPTY_DRAFTS);
	const [years, setYears] = useState<number | null>(null);
	const [busy, setBusy] = useState(false);
	const whatBox = useRef<HTMLDivElement>(null);

	useImperativeHandle(ref, () => ({
		focus: () => whatBox.current?.querySelector("input")?.focus(),
	}));

	useEffect(() => {
		if (autoFocus) whatBox.current?.querySelector("input")?.focus();
	}, [autoFocus]);

	const drafted = applyDrafts(picked, drafts, room);
	const keywords: Keywords = {
		...(drafted ?? picked),
		minMonths: monthsOf(years),
	};
	const conditions = conditionsOfKeywords(keywords);
	const nothing = conditions.length === 0;
	const entry = <F extends KeywordField>(field: F) => ({
		field,
		// 这一框写着的还没算数，别的框写着的先占位
		keywords: { ...keywords, [field]: picked[field] },
		room,
		draft: drafts[field],
		onValuesChange: (target: KeywordField, values: string[]) =>
			setPicked((k) => ({ ...k, [target]: values })),
		onTyped: (text: string) =>
			setDrafts((current) => ({ ...current, [field]: { text } })),
		onOffered: (text: string, offered: readonly Suggestion[]) =>
			setDrafts((current) =>
				current[field].text === text
					? { ...current, [field]: { text, offered } }
					: current,
			),
	});

	return (
		<form
			onSubmit={async (event) => {
				event.preventDefault();
				if (nothing || busy || drafted === null) return;
				setBusy(true);
				try {
					if (await onSearch(conditions)) {
						setPicked(NO_KEYWORDS);
						setDrafts(EMPTY_DRAFTS);
						setYears(null);
					}
				} finally {
					setBusy(false);
				}
			}}
		>
			<ChatInput size={size}>
				<ChatInputBody>
					<TermEntry {...entry("what")} variant="borderless">
						{({ input, tags, note }) => (
							<>
								<div
									className="flex min-w-0 flex-wrap items-center gap-1"
									ref={whatBox}
								>
									{tags}
									{input}
								</div>
								{picked.what.length === 0 && !drafts.what.text && (
									<ChatInputPlaceholder
										hint={
											<span className="inline-flex items-center">
												按<Hotkey keys="enter" variant="borderless" />
												添加，多个需同时满足
											</span>
										}
									>
										输入经历或技能，例如：推荐算法
									</ChatInputPlaceholder>
								)}
								{note && (
									<p className="pb-1 text-fg-secondary text-xs">{note}</p>
								)}
							</>
						)}
					</TermEntry>
				</ChatInputBody>
				<ChatInputBar
					left={
						<>
							{left}
							{NAMED_FIELDS.map((field) => (
								<NameButton key={field} {...entry(field)} />
							))}
							<YearsMenu
								disabled={keywords.what.length === 0}
								onChange={setYears}
								value={years}
							/>
						</>
					}
					right={
						<ChatInputSend
							aria-label="搜索"
							disabled={nothing || drafted === null}
							loading={busy}
						/>
					}
				/>
			</ChatInput>
		</form>
	);
}

function NameButton(entry: Entry & { field: NamedField }) {
	const { field, keywords, room, draft, onValuesChange, onTyped } = entry;
	const [open, setOpen] = useState(false);
	const values = keywords[field];
	const label = KEYWORD_LABEL[field];
	const shown =
		values.length === 0
			? label
			: values.length === 1
				? values[0]
				: `${values[0]} 等 ${values.length} 个`;
	return (
		<Popover
			content={
				<div className="flex w-72 flex-col gap-2">
					<TermEntry
						{...entry}
						placeholder={
							AS_TYPED[field]
								? `输入${label}，回车添加`
								: `输入${label}，从建议里选`
						}
						variant="filled"
					>
						{({ input, tags, note }) => (
							<>
								{input}
								<p
									className={cn(
										"text-xs",
										note ? "text-fg-secondary" : "text-fg-tertiary",
									)}
								>
									{note ?? "满足任一即可"}
								</p>
								{values.length > 0 && (
									<div className="flex flex-wrap gap-1">{tags}</div>
								)}
							</>
						)}
					</TermEntry>
				</div>
			}
			onOpenChange={(open) => {
				if (open) return setOpen(true);
				const settled = applyDrafts(keywords, { [field]: draft }, room);
				if (settled === null) return;
				onValuesChange(field, settled[field]);
				onTyped("");
				setOpen(false);
			}}
			open={open}
			placement="bottomLeft"
			trigger="click"
		>
			<ChatInputAction
				aria-label={
					values.length > 0 ? `${label}：${values.join("、")}` : label
				}
				chevron
				icon={NAME_ICON[field]}
			>
				{shown}
			</ChatInputAction>
		</Popover>
	);
}

function YearsMenu({
	value,
	onChange,
	disabled,
}: {
	value: number | null;
	onChange: (years: number | null) => void;
	disabled: boolean;
}) {
	const steps =
		value === null || YEAR_STEPS.includes(value)
			? YEAR_STEPS
			: [...YEAR_STEPS, value].sort((a, b) => a - b);
	const label = (years: number | null) =>
		years === null ? "不限" : `至少 ${years} 年`;
	return (
		<DropdownMenuRoot>
			<DropdownMenuTrigger>
				<ChatInputAction
					aria-label={`累计年限：${label(value)}`}
					chevron
					disabled={disabled}
					icon={ClockIcon}
					title={disabled ? "先填经历或技能" : undefined}
				>
					{value === null ? "累计年限" : label(value)}
				</ChatInputAction>
			</DropdownMenuTrigger>
			<DropdownMenuPortal>
				<DropdownMenuPositioner>
					<DropdownMenuPopup>
						<DropdownMenuHeader className="text-fg-secondary text-xs">
							每个经历或技能分别累计
						</DropdownMenuHeader>
						<DropdownMenuRadioGroup
							onValueChange={(next) =>
								onChange(next === "" ? null : Number(next))
							}
							value={value === null ? "" : String(value)}
						>
							{[null, ...steps].map((years) => (
								<DropdownMenuRadioItemPrimitive
									key={years ?? "none"}
									label={label(years)}
									value={years === null ? "" : String(years)}
								>
									<DropdownMenuItemContent>
										<DropdownMenuItemIcon>
											<DropdownMenuRadioItemIndicator>
												<Icon icon={CheckIcon} />
											</DropdownMenuRadioItemIndicator>
										</DropdownMenuItemIcon>
										<DropdownMenuItemLabel>
											{label(years)}
										</DropdownMenuItemLabel>
									</DropdownMenuItemContent>
								</DropdownMenuRadioItemPrimitive>
							))}
						</DropdownMenuRadioGroup>
					</DropdownMenuPopup>
				</DropdownMenuPositioner>
			</DropdownMenuPortal>
		</DropdownMenuRoot>
	);
}

type TermOption = AutoCompleteOption & { pick: () => void };

function TermEntry({
	keywords,
	room,
	field,
	draft,
	onValuesChange,
	onTyped,
	onOffered,
	variant,
	placeholder = "",
	children,
}: Entry & {
	variant: "borderless" | "filled";
	placeholder?: string;
	children: (parts: {
		input: ReactNode;
		tags: ReactNode;
		note: string | null;
	}) => ReactNode;
}) {
	const [failed, setFailed] = useState(false);
	const [open, setOpen] = useState(false);
	const [highlighted, setHighlighted] = useState<string | null>(null);
	const [rejected, setRejected] = useState<string | null>(null);
	const [pending, startTransition] = useTransition();
	const asking = useRef<AbortController | null>(null);
	const values = keywords[field];
	const limit = keywordLimit(keywords, field, room);
	const full = values.length >= limit;
	const words = splitKeywords(draft.text);
	const found = full ? undefined : draft.offered;
	useEffect(() => () => asking.current?.abort(), []);

	function ask(text: string) {
		onTyped(text);
		setRejected(null);
		asking.current?.abort();
		const [needle, ...more] = splitKeywords(text);
		if (!needle || more.length > 0 || full) {
			setFailed(false);
			return;
		}
		const controller = new AbortController();
		asking.current = controller;
		startTransition(async () => {
			setFailed(false);
			try {
				const list = await suggestTerms({
					data: { field, q: needle },
					signal: controller.signal,
				});
				if (controller.signal.aborted) return;
				startTransition(() => onOffered(text, list));
			} catch {
				if (controller.signal.aborted) return;
				startTransition(() => setFailed(true));
			}
		});
	}

	function settle(target: KeywordField, next: string[]) {
		if (next !== keywords[target]) onValuesChange(target, next);
		setHighlighted(null);
		ask("");
	}

	/** 收不下的字留在框里，note 说明原因。 */
	function addTyped(typed: Draft) {
		const added = addDraft(keywords, field, typed, room);
		if ("values" in added) return settle(field, added.values);
		const left = splitKeywords(typed.text).join("、");
		if (left !== draft.text || failed) ask(left);
	}

	function addSuggested({ field: target, value }: Suggestion) {
		const added = addKeyword(keywords, target, value, room);
		if ("values" in added) return settle(target, added.values);
		setRejected(added.problem);
	}

	const typed = addDraft(keywords, field, draft, room);
	const asTyped =
		"values" in typed && typed.values !== values ? words.join("、") : null;
	const typedNote =
		words.length > 1 ? `分成 ${words.length} 个添加` : AS_TYPED[field];
	const industryNote = () => {
		if (field !== "industry" || words.length !== 1 || full) return null;
		if (failed) return "暂时没有建议，请稍后再试。";
		return found?.length === 0 ? "当前范围内没有匹配的行业。" : null;
	};
	const option = (
		id: string,
		value: string,
		note: string | null,
		pick: () => void,
	): TermOption => ({
		id,
		label: (
			<span className="flex min-w-0 flex-1 items-baseline justify-between gap-3">
				<Text className="min-w-0" ellipsis>
					{value}
				</Text>
				{note && (
					<Text className="shrink-0" size="xs" type="secondary">
						{note}
					</Text>
				)}
			</span>
		),
		pick,
		value,
	});
	const options = [
		...(asTyped && typedNote
			? [option("typed", asTyped, typedNote, () => addTyped(draft))]
			: []),
		...(found ?? [])
			.filter(
				(s) =>
					!keywords[s.field].includes(s.value) &&
					!(typedNote && s.field === field && s.value === asTyped),
			)
			.map((s) =>
				option(
					`${s.field}:${s.value}`,
					s.value,
					dots(
						s.field === field ? null : KEYWORD_LABEL[s.field],
						s.people === null ? null : `${s.people} 人`,
					),
					() => addSuggested(s),
				),
			),
	];

	const shown = open && options.length > 0;

	const note =
		rejected ??
		industryNote() ??
		("problem" in typed ? typed.problem : null) ??
		(failed ? "暂无建议，可直接回车添加。" : full ? fullText(limit) : null);

	const tags = values.map((v) => (
		<Tag
			closable
			key={v}
			onClose={() =>
				onValuesChange(
					field,
					values.filter((x) => x !== v),
				)
			}
		>
			{v}
		</Tag>
	));

	const input = (
		// 无高亮候选项时回车直接添加当前输入；有高亮项时交由 AutoComplete 选中，输入为空时放行表单提交
		<div
			className="min-w-32 flex-1"
			onKeyDownCapture={(event) => {
				if (event.nativeEvent.isComposing) return;
				if (
					event.key === "Enter" &&
					!(shown && options.some((o) => o.id === highlighted)) &&
					words.length > 0
				) {
					event.preventDefault();
					event.stopPropagation();
					addTyped(draft);
				} else if (
					event.key === "Backspace" &&
					!draft.text &&
					values.length > 0
				) {
					onValuesChange(field, values.slice(0, -1));
				}
			}}
			onPasteCapture={(event) => {
				const text = pastedInto(event);
				if (!text) return;
				event.preventDefault();
				addTyped({ text });
			}}
		>
			<AutoComplete
				aria-label={KEYWORD_LABEL[field]}
				filter={null}
				onChange={ask}
				onItemHighlighted={(item) =>
					setHighlighted((item as TermOption | undefined)?.id ?? null)
				}
				onOpenChange={setOpen}
				onSelect={(picked) => picked.pick()}
				open={shown}
				options={options}
				placeholder={placeholder}
				suffix={
					pending ? <Icon icon={LoaderCircle} size="small" spin /> : undefined
				}
				value={draft.text}
				variant={variant}
			/>
		</div>
	);

	return children({ input, note, tags });
}

/** 粘进来的带着换行或分隔符时给出粘完以后的整段字；单行框会把换行吞掉，前后的词连成一个，所以要抢在它前面读。 */
function pastedInto(event: ClipboardEvent<HTMLElement>): string | null {
	const input = event.target;
	const pasted = event.clipboardData.getData("text");
	if (
		!(input instanceof HTMLInputElement) ||
		!separated(pasted) ||
		splitKeywords(pasted).length === 0
	)
		return null;
	const { value, selectionStart, selectionEnd } = input;
	return (
		value.slice(0, selectionStart ?? value.length) +
		pasted +
		value.slice(selectionEnd ?? value.length)
	);
}
