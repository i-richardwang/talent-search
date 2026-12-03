import { useRouter } from "@tanstack/react-router";
import { UserRoundIcon } from "lucide-react";
import { type ReactElement, useState } from "react";
import { othersProtected, protectedNotice } from "#/lib/person-status";
import type { PersonOwnerSummary } from "#/search/result";
import { loadOwnerCandidates, setPersonOwner } from "#/server/talent-functions";
import { OwnerName } from "./person-status";
import { usePoolPermissions } from "./pool-permissions";
import { Button } from "./ui/button";
import {
	type DropdownItem,
	DropdownMenuPopup,
	DropdownMenuPortal,
	DropdownMenuPositioner,
	DropdownMenuRoot,
	DropdownMenuTrigger,
	renderDropdownMenuItems,
} from "./ui/dropdown-menu";
import { confirmModal } from "./ui/modal";
import { toast } from "./ui/toast";
import { ToolbarButton } from "./ui/toolbar";
import { ValueTrigger } from "./ui/value-trigger";

/*
 * 跟进人怎么换，名单的一格、详情里的跟进人一行和批量都用这里的同一个下拉菜单：
 * 没人跟进时「认领」，别人在跟进时「接手」，自己的人「转交给」同事或「放弃」，
 * 一次给好几个人或管理员替别人换人是「分配」。别人在保护期内跟进时，菜单的分组标题
 * 说一句，接手前再确认一次。
 */

type Colleague = { id: string; name: string };
type Colleagues = Colleague[] | "loading" | "error";

/** 这个人现在的跟进人。 */
export type CurrentOwner = Pick<
	PersonOwnerSummary,
	"id" | "name" | "activeProtection"
>;

/** 打开菜单时取一次可选的同事；菜单开着时迟到的应答照样填进去。 */
function useColleagues(load: () => Promise<Colleague[]>) {
	const [colleagues, setColleagues] = useState<Colleagues>("loading");
	const fetch = () => {
		setColleagues("loading");
		load().then(setColleagues, () => setColleagues("error"));
	};
	return [colleagues, fetch] as const;
}

function colleagueGroup(
	label: string,
	colleagues: Colleagues,
	exclude: readonly (string | null)[],
	pick: (colleague: Colleague) => void,
): DropdownItem {
	const status = (text: string): DropdownItem => ({
		children: [{ disabled: true, key: "status", label: text }],
		label,
		type: "group",
	});
	if (colleagues === "loading") return status("正在载入同事…");
	if (colleagues === "error") return status("同事名单没有载入");
	const choices = colleagues.filter((c) => !exclude.includes(c.id));
	if (!choices.length) return status("没有可选的同事");
	return {
		children: choices.map((c) => ({
			key: c.id,
			label: c.name,
			onClick: () => pick(c),
		})),
		label,
		type: "group",
	};
}

function AssignMenu({
	trigger,
	items,
	load,
}: {
	trigger: ReactElement;
	items: (colleagues: Colleagues) => DropdownItem[];
	load: () => Promise<Colleague[]>;
}) {
	const [colleagues, fetch] = useColleagues(load);
	return (
		<DropdownMenuRoot
			onOpenChange={(open) => {
				if (open) fetch();
			}}
		>
			<DropdownMenuTrigger>{trigger}</DropdownMenuTrigger>
			<DropdownMenuPortal>
				<DropdownMenuPositioner>
					<DropdownMenuPopup>
						{renderDropdownMenuItems(items(colleagues))}
					</DropdownMenuPopup>
				</DropdownMenuPositioner>
			</DropdownMenuPortal>
		</DropdownMenuRoot>
	);
}

/**
 * 一个人的跟进人：写「我」、人名或「未分配」，能换时点开是换人的菜单。`owner` 带着当前账号
 * 能做的（`ownerActions`），全都不能做时只是一个名字。
 */
export function OwnerMenu({
	personId,
	owner,
	onChanged,
}: {
	personId: string;
	owner: PersonOwnerSummary;
	/** 换完之后刷新名单或详情；缺省刷新整个页面的数据。 */
	onChanged?: () => Promise<void> | void;
}) {
	const router = useRouter();
	const { viewerId } = usePoolPermissions();
	const [busy, setBusy] = useState(false);
	const mine = Boolean(owner.id && owner.id === viewerId);
	const name = <OwnerName owner={owner} viewerId={viewerId} />;
	// 没人跟进时能认领的人，也能直接分给同事（服务端按「分配」做，只分给看得到这个人的同事）
	const assignFree = !owner.id && owner.claim !== null;
	if (!owner.claim && !owner.canTransfer && !owner.canRelease && !assignFree)
		return name;

	async function run(
		input: Parameters<typeof setPersonOwner>[0]["data"],
		done: string,
	) {
		setBusy(true);
		try {
			const { updated } = await setPersonOwner({ data: input });
			if (!updated) throw new Error("对方看不到这位候选人，或已有同事在跟进");
			toast.success(done);
			await (onChanged ? onChanged() : router.invalidate());
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "跟进人没有改成");
		} finally {
			setBusy(false);
		}
	}

	function claim() {
		if (owner.claim === "confirm") {
			confirmModal({
				content: `${protectedNotice(owner.name)}。接手前先和对方沟通，免得重复打扰候选人。`,
				okText: "接手",
				onOk: () =>
					run(
						{ action: "claim", confirmTakeover: true, personId },
						"已接手跟进",
					),
				title: "接手跟进？",
			});
			return;
		}
		void run({ action: "claim", personId }, owner.id ? "已接手跟进" : "已认领");
	}

	function release() {
		confirmModal({
			content: "放弃后这位候选人没有跟进人，同事可以认领。联系记录都还在。",
			okText: "放弃",
			onOk: () => run({ action: "release", personId }, "已放弃跟进"),
			title: "放弃跟进？",
		});
	}

	const items = (colleagues: Colleagues): DropdownItem[] => {
		const list: DropdownItem[] = [];
		if (owner.claim) {
			const item = {
				key: "claim",
				label: owner.id ? "接手" : "认领",
				onClick: claim,
			};
			list.push(
				othersProtected(owner, viewerId)
					? {
							children: [item],
							label: protectedNotice(owner.name),
							type: "group",
						}
					: item,
			);
		}
		if (owner.canTransfer && owner.id)
			list.push(
				colleagueGroup(
					mine ? "转交给" : "分配给",
					colleagues,
					[viewerId, owner.id],
					(c) =>
						void run(
							{ action: "transfer", personId, toUserId: c.id },
							mine ? `已转交给 ${c.name}` : `已分配给 ${c.name}`,
						),
				),
			);
		else if (assignFree)
			list.push(
				colleagueGroup(
					"分配给",
					colleagues,
					[viewerId],
					(c) =>
						void run(
							{ action: "assign", people: [personId], toUserId: c.id },
							`已分配给 ${c.name}`,
						),
				),
			);
		if (owner.canRelease && mine)
			list.push(
				{ type: "divider" },
				{ key: "release", label: "放弃", onClick: release },
			);
		return list;
	};

	return (
		<AssignMenu
			items={items}
			load={() => loadOwnerCandidates({ data: { personId } })}
			trigger={
				<ValueTrigger aria-label="跟进人，点开可换人" disabled={busy}>
					{name}
				</ValueTrigger>
			}
		/>
	);
}

/**
 * 勾选的人一起分配跟进人：分给自己或同事，或放弃自己跟进的人（管理员可以放掉任何人的）。
 * 在职员工没有跟进人，同事保护期内的人服务端不动，结果在提示里说一句。
 */
export function BulkAssign({
	people,
	loadAssignees,
	assign,
	onAssigned,
}: {
	people: readonly {
		personId: string;
		talentType: string;
		ownerId: string | null;
	}[];
	loadAssignees: () => Promise<Colleague[]>;
	assign: (
		people: string[],
		toUserId: string | null,
	) => Promise<{ updated: number; skipped: number }>;
	onAssigned: () => void;
}) {
	const { admin, viewerId } = usePoolPermissions();
	const [busy, setBusy] = useState(false);
	const external = people.filter((p) => p.talentType === "外部候选人");
	const employees = people.length - external.length;
	const releasable = external.filter((p) => admin || p.ownerId === viewerId);

	async function run(
		targets: readonly { personId: string }[],
		toUserId: string | null,
		done: string,
	) {
		setBusy(true);
		try {
			const { updated, skipped } = await assign(
				targets.map((p) => p.personId),
				toUserId,
			);
			onAssigned();
			toast.success(
				[
					`${done} ${updated} 人`,
					employees > 0 && `在职员工没有跟进人，跳过 ${employees} 人`,
					skipped > 0 && `${skipped} 人有同事近期在跟进或对方看不到，没有改`,
				]
					.filter(Boolean)
					.join("；"),
			);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "跟进人没有改成");
		} finally {
			setBusy(false);
		}
	}

	const items = (colleagues: Colleagues): DropdownItem[] => {
		if (!external.length)
			return [
				{
					disabled: true,
					key: "none",
					label: "选中的都是在职员工，没有跟进人",
				},
			];
		const group = colleagueGroup("分配给", colleagues, [viewerId], (c) =>
			run(external, c.id, `已分配给 ${c.name}`),
		);
		const list: DropdownItem[] = [
			{
				children: [
					{
						key: "me",
						label: "我",
						onClick: () => void run(external, viewerId, "已分配给我"),
					},
					...(group.type === "group" ? group.children : []),
				],
				label: "分配给",
				type: "group",
			},
		];
		if (releasable.length)
			list.push(
				{ type: "divider" },
				{
					key: "release",
					label: "放弃",
					onClick: () =>
						confirmModal({
							content:
								"放弃后这些候选人没有跟进人，同事可以认领。联系记录都还在。",
							okText: "放弃",
							onOk: () => run(releasable, null, "已放弃跟进"),
							title: `放弃跟进 ${releasable.length} 人？`,
						}),
				},
			);
		return list;
	};

	return (
		<AssignMenu
			items={items}
			load={loadAssignees}
			trigger={
				<ToolbarButton
					render={
						<Button
							icon={UserRoundIcon}
							loading={busy}
							size="small"
							type="text"
						/>
					}
				>
					分配跟进人
				</ToolbarButton>
			}
		/>
	);
}
