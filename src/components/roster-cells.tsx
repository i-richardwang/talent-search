import { MoreHorizontalIcon } from "lucide-react";
import {
	createContext,
	type ReactElement,
	type ReactNode,
	use,
	useState,
} from "react";
import type { PersonCard } from "#/db/schema";
import { TOUCH_INTENTS, type Touch } from "#/ingestion/touch";
import {
	daysFrom,
	intentOf,
	othersProtected,
	protectedNotice,
	STATUS_FIELD,
} from "#/lib/person-status";
import type { MemberStage } from "#/lib/sourcing-list";
import { ownerActions, type TouchTakeover } from "#/lib/talent-pool";
import { type CurrentOwner, OwnerMenu } from "./person-owner";
import {
	DayText,
	FollowUpSelect,
	IntentSelect,
	StageSelect,
} from "./person-status";
import { TouchForm } from "./person-touches";
import { usePoolPermissions } from "./pool-permissions";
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

/*
 * 人员名单（人才池、寻访清单、我的跟进）里一行的格子。同一种格子在三张表里是同一个组件，
 * 格名和表头取自 `STATUS_FIELD`。一行定高：名字下面那一行总占着，日期、备注都只写一行，
 * 行尾的动作每一行一样多。求职意向、下次跟进、跟进人只属于外部候选人，员工这几格空着。
 *
 * 写动作经 `Roster` 交进来：改意向、改下次跟进都是登记一次今天的联系。
 */

type RosterValue = {
	today: string;
	/** 登记一条联系；不给就是只读。 */
	saveTouch?: (
		personId: string,
		touch: Touch,
		takeover?: TouchTakeover,
	) => Promise<void>;
	/** 写完之后重取这一页名单。 */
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

/** 一行里的人。三张名单的行都按 `person_card` 的列名带着这几项，整行直接交给格子。 */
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

/** 改意向、改日期时登记的那条联系：今天联系过，没改的那一项照旧。 */
function touchOf(
	person: RosterPerson,
	today: string,
	change: Partial<Touch>,
): Touch {
	const intent = TOUCH_INTENTS.find((v) => v === person.touchIntent) ?? null;
	// 约的日子已经过了，这次联系就是那次跟进，下次跟进空着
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
	const { operate } = usePoolPermissions();
	if (!saveTouch || !operate || person.talentType !== EXTERNAL) return null;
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

/* 勾选 */

/** 表头的全选框：勾上本页能勾的人，部分勾上时是横杠。 */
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

/**
 * 勾选属于这一页名单：换筛选、翻页（`scope` 变了）就清空。`ids` 是本页能勾的人，
 * 返回的 `picked` 只含其中勾上的。
 */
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

/* 人 */

/** 名字是通往详情的链接（`link` 传路由的 `<Link>`），下面一行公司或部门 · 岗位，空着也占一行。 */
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

/* 状态 */

export function IntentCell({ person }: { person: RosterPerson }) {
	const save = useSaveTouch(person);
	const { viewerId } = usePoolPermissions();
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
	const viewer = usePoolPermissions();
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
								operate: viewer.operate,
							},
						),
					}}
					personId={person.personId}
				/>
			)}
		</TableCell>
	);
}

/**
 * 联系备注或清单备注：占满一行剩下的宽度，写不下就截断，悬停看全文。给了 `editor` 时悬停总能看到全文和
 * 最近改过阶段或备注的人。
 */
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

/* 行尾 */

/**
 * 行尾的动作：登记联系的按钮，和放别的动作的「…」菜单。整张表有这一列时每一行都画同样的
 * 控件；对这一行不适用（员工不登记联系）就停用，不空着。
 */
export function ActionsCell({
	person,
	contact,
	more,
}: {
	person: RosterPerson;
	/** 打开登记联系；不给就没有这个按钮。 */
	contact?: () => void;
	/** 「…」菜单里的项；不给就没有这个菜单。 */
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

/* 登记联系 */

/** 行尾「登记联系」打开的对话框；别人在保护期内跟进时表单顶上提醒一次。 */
export function TouchDialog({
	person,
	draft,
	onClose,
}: {
	person: RosterPerson;
	/** 把一段纪要整理成联系记录；不给就只能手填。 */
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
