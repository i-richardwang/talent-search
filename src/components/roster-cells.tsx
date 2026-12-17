import { MoreHorizontalIcon } from "lucide-react";
import {
	createContext,
	type ReactElement,
	type ReactNode,
	use,
	useState,
} from "react";
import { ownerActions, type TouchTakeover } from "#/kernel/candidates";
import {
	daysFrom,
	intentOf,
	othersProtected,
	protectedNotice,
	STATUS_FIELD,
} from "#/kernel/person-status";
import type { MemberStage } from "#/kernel/sourcing-list";
import { TOUCH_INTENTS, type Touch } from "#/kernel/touch";
import type { PersonCard } from "#/platform/db/schema";
import { type CurrentOwner, OwnerMenu } from "./person-owner";
import {
	DayText,
	FollowUpSelect,
	IntentSelect,
	StageSelect,
} from "./person-status";
import { TouchForm } from "./person-touches";
import { ActionIcon } from "./ui/action-icon";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import {
	type DropdownItem,
	DropdownMenuPopup,
	DropdownMenuPortal,
	DropdownMenuPositioner,
	DropdownMenuRoot,
	DropdownMenuTrigger,
	renderDropdownMenuItems,
} from "./ui/dropdown-menu";
import { Modal, ModalBody } from "./ui/modal";
import { TableCell, TableHead } from "./ui/table";
import { Text } from "./ui/text";
import { TextLink } from "./ui/text-link";
import { toast } from "./ui/toast";
import { Tooltip } from "./ui/tooltip";
import { useViewerPermissions } from "./viewer-permissions";

type RosterValue = {
	today: string;
	saveTouch?: (
		personId: string,
		touch: Touch,
		takeover?: TouchTakeover,
	) => Promise<void>;
	refresh: () => Promise<void> | void;
};

const RosterContext = createContext<RosterValue | null>(null);

export function Roster({
	children,
	...value
}: RosterValue & { children: ReactNode }) {
	return <RosterContext value={value}>{children}</RosterContext>;
}

function useRoster() {
	const value = use(RosterContext);
	if (!value) throw new Error("名单的格子要放在 Roster 里");
	return value;
}

const EXTERNAL = "外部候选人";

export type RosterPerson = Pick<
	PersonCard,
	| "personId"
	| "name"
	| "talentType"
	| "touchIntent"
	| "nextFollowUpAt"
	| "ownerId"
	| "ownerName"
	| "ownerProtected"
>;

function ownerOf(person: RosterPerson): CurrentOwner {
	return {
		activeProtection: person.ownerProtected,
		id: person.ownerId,
		name: person.ownerName,
	};
}

function touchOf(
	person: RosterPerson,
	today: string,
	change: Partial<Touch>,
): Touch {
	const intent = TOUCH_INTENTS.find((v) => v === person.touchIntent) ?? null;
	// 已过期的下次跟进视为本次已完成，不再沿用
	const nextFollowUp =
		person.nextFollowUpAt && daysFrom(person.nextFollowUpAt, today) >= 0
			? person.nextFollowUpAt
			: null;
	return {
		intent,
		nextFollowUp,
		notes: "",
		touched: today,
		...change,
	};
}

function useSaveTouch(person: RosterPerson) {
	const { saveTouch, refresh, today } = useRoster();
	const { abilities } = useViewerPermissions();
	if (
		!saveTouch ||
		!abilities["pool:operate"] ||
		person.talentType !== EXTERNAL
	)
		return null;
	return async (change: Partial<Touch>, done: string) => {
		try {
			await saveTouch(person.personId, touchOf(person, today, change));
			toast.success(done);
		} catch (error) {
			toast.error(
				error instanceof Error ? error.message : "没有保存，请稍后再试",
			);
			return;
		}
		await refresh();
	};
}

export function SelectHead({
	ids,
	picked,
	onChange,
}: {
	ids: readonly string[];
	picked: readonly string[];
	onChange: (ids: string[]) => void;
}) {
	return (
		<TableHead cellSlot="select">
			<Checkbox
				aria-label="选择本页全部"
				checked={picked.length > 0 && picked.length === ids.length}
				disabled={!ids.length}
				indeterminate={picked.length > 0 && picked.length < ids.length}
				onChange={(checked) => onChange(checked ? [...ids] : [])}
			/>
		</TableHead>
	);
}

export function SelectCell({
	name,
	checked,
	onChange,
}: {
	name: string;
	checked: boolean;
	onChange: (checked: boolean) => void;
}) {
	return (
		<TableCell cellSlot="select">
			<Checkbox
				aria-label={`选择${name}`}
				checked={checked}
				onChange={onChange}
			/>
		</TableCell>
	);
}

export function useRowSelection(scope: string, ids: readonly string[]) {
	const [selection, setSelection] = useState({
		ids: [] as string[],
		scope,
	});
	const picked =
		selection.scope === scope
			? ids.filter((id) => selection.ids.includes(id))
			: [];
	const select = (next: string[]) => setSelection({ ids: next, scope });
	const toggle = (id: string, checked: boolean) =>
		select(checked ? [...picked, id] : picked.filter((p) => p !== id));
	return { picked, select, toggle };
}

export function PersonCell({
	name,
	role,
	link,
}: {
	name: string;
	role: string;
	link: ReactElement;
}) {
	return (
		<TableCell cellSlot="title" className="min-w-40 max-w-64">
			<div className="flex min-w-0 flex-col">
				<TextLink className="truncate" render={link} tabIndex={-1}>
					{name}
				</TextLink>
				<Text ellipsis={{ tooltip: true }} size="xs" type="secondary">
					{role || " "}
				</Text>
			</div>
		</TableCell>
	);
}

export function IntentCell({ person }: { person: RosterPerson }) {
	const save = useSaveTouch(person);
	const { viewerId } = useViewerPermissions();
	const intent = intentOf(person);
	const owner = ownerOf(person);
	return (
		<TableCell cellLabel={STATUS_FIELD.intent} className="whitespace-nowrap">
			{person.talentType === EXTERNAL && (
				<IntentSelect
					intent={intent}
					notice={
						othersProtected(owner, viewerId)
							? protectedNotice(owner.name)
							: undefined
					}
					onChange={
						save ? (next) => save({ intent: next }, "已改求职意向") : undefined
					}
				/>
			)}
		</TableCell>
	);
}

export function StageCell({
	stage,
	onChange,
}: {
	stage: MemberStage;
	onChange?: (next: MemberStage) => Promise<void> | void;
}) {
	return (
		<TableCell cellLabel={STATUS_FIELD.stage} className="whitespace-nowrap">
			<StageSelect onChange={onChange} stage={stage} />
		</TableCell>
	);
}

export function FollowUpCell({ person }: { person: RosterPerson }) {
	const save = useSaveTouch(person);
	const { today } = useRoster();
	return (
		<TableCell
			cellLabel={STATUS_FIELD.nextFollowUp}
			className="whitespace-nowrap"
		>
			{person.talentType === EXTERNAL && (
				<FollowUpSelect
					date={person.nextFollowUpAt}
					onChange={
						save
							? (next) => save({ nextFollowUp: next }, "已改下次跟进")
							: undefined
					}
					today={today}
				/>
			)}
		</TableCell>
	);
}

export function LastTouchedCell({ date }: { date: string | null }) {
	const { today } = useRoster();
	return (
		<TableCell
			cellLabel={STATUS_FIELD.lastTouched}
			className="whitespace-nowrap"
		>
			<DayText date={date} today={today} />
		</TableCell>
	);
}

export function OwnerCell({ person }: { person: RosterPerson }) {
	const { refresh } = useRoster();
	const viewer = useViewerPermissions();
	return (
		<TableCell cellLabel={STATUS_FIELD.owner} className="whitespace-nowrap">
			{person.talentType === EXTERNAL && (
				<OwnerMenu
					onChanged={refresh}
					owner={{
						...ownerOf(person),
						...ownerActions(
							{
								external: true,
								ownerId: person.ownerId,
								ownerProtected: person.ownerProtected,
							},
							{
								admin: viewer.admin,
								id: viewer.viewerId,
								operate: viewer.abilities["pool:operate"],
							},
						),
					}}
					personId={person.personId}
				/>
			)}
		</TableCell>
	);
}

export function NoteCell({
	label,
	note,
	editor,
}: {
	label: string;
	note: string | null;
	editor?: string;
}) {
	const text = (
		<Text
			as="div"
			ellipsis={editor ? true : { tooltip: true }}
			type="secondary"
		>
			{note}
		</Text>
	);
	return (
		<TableCell cellLabel={label} fill>
			{editor && note ? (
				<Tooltip
					title={
						<>
							{note}
							<br />
							最近由 {editor} 修改
						</>
					}
				>
					{text}
				</Tooltip>
			) : (
				text
			)}
		</TableCell>
	);
}

export function ActionsCell({
	person,
	contact,
	more,
}: {
	person: RosterPerson;
	contact?: () => void;
	more?: DropdownItem[];
}) {
	return (
		<TableCell cellSlot="extra" className="whitespace-nowrap text-end">
			<div className="inline-flex items-center justify-end gap-1">
				{contact && (
					<Button
						disabled={person.talentType !== EXTERNAL}
						onClick={contact}
						size="small"
						title={
							person.talentType === EXTERNAL
								? undefined
								: "在职员工不在这里登记联系"
						}
						type="text-secondary"
					>
						登记联系
					</Button>
				)}
				{more && <MoreMenu items={more} name={person.name} />}
			</div>
		</TableCell>
	);
}

export function MoreMenu({
	name,
	items,
}: {
	name: string;
	items: DropdownItem[];
}) {
	return (
		<DropdownMenuRoot>
			<DropdownMenuTrigger>
				<ActionIcon
					aria-label={`更多操作 · ${name}`}
					disabled={!items.length}
					icon={MoreHorizontalIcon}
					size="small"
					title="更多操作"
				/>
			</DropdownMenuTrigger>
			<DropdownMenuPortal>
				<DropdownMenuPositioner align="end">
					<DropdownMenuPopup>
						{renderDropdownMenuItems(items)}
					</DropdownMenuPopup>
				</DropdownMenuPositioner>
			</DropdownMenuPortal>
		</DropdownMenuRoot>
	);
}

export function TouchDialog({
	person,
	draft,
	onClose,
}: {
	person: RosterPerson;
	draft?: (personId: string, text: string, today: string) => Promise<Touch>;
	onClose: () => void;
}) {
	const { saveTouch, refresh } = useRoster();
	if (!saveTouch) return null;
	return (
		<Modal onCancel={onClose} open title={`登记联系 · ${person.name}`}>
			<ModalBody>
				<TouchForm
					draft={draft && ((text, day) => draft(person.personId, text, day))}
					onCancel={onClose}
					owner={ownerOf(person)}
					save={async (touch, takeover) => {
						await saveTouch(person.personId, touch, takeover);
						onClose();
						await refresh();
					}}
				/>
			</ModalBody>
		</Modal>
	);
}
