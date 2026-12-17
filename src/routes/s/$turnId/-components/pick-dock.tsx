import { ListIcon, ListPlusIcon, XIcon } from "lucide-react";
import { CollectToList } from "#/components/sourcing-list-actions";
import { ActionIcon } from "#/components/ui/action-icon";
import { Button } from "#/components/ui/button";
import { List, ListItem } from "#/components/ui/list";
import { Popover } from "#/components/ui/popover";
import { Text } from "#/components/ui/text";
import { Toolbar, ToolbarButton } from "#/components/ui/toolbar";
import type { Pick, Picks } from "../-lib/picks";

/** collect 为 false 时只留人数与名单，已选的人仍作为AI 助手的上下文。 */
export function PickDock({
	picks,
	root,
	collect,
}: {
	root?: string;
	picks: Picks;
	collect: boolean;
}) {
	const { clear, picked, remove, shownIds } = picks;
	const chosen = [...picked.values()].sort((a, b) => a.rank - b.rank);
	if (chosen.length === 0) return null;

	return (
		<Toolbar
			aria-label="已选择的人"
			clearHotkey="esc"
			count={chosen.length}
			onClear={clear}
		>
			<Chosen chosen={chosen} onList={new Set(shownIds)} onRemove={remove} />
			{collect && (
				<CollectToList
					people={chosen.map((p) => p.personId)}
					root={root}
					trigger={(open, opening) => (
						<ToolbarButton
							onClick={open}
							render={
								<Button
									icon={ListPlusIcon}
									loading={opening}
									size="small"
									type="text"
								/>
							}
						>
							加入清单
						</ToolbarButton>
					)}
				/>
			)}
		</Toolbar>
	);
}

function Chosen({
	chosen,
	onList,
	onRemove,
}: {
	chosen: Pick[];
	onList: ReadonlySet<string>;
	onRemove: (personId: string) => void;
}) {
	return (
		<Popover
			width={256}
			content={
				<>
					<Text as="div" className="px-1" weight="medium">
						已选的人
					</Text>
					<List className="-mx-1">
						{chosen.map((one) => (
							<ListItem
								actions={
									<ActionIcon
										aria-label={`移除 ${one.name}`}
										icon={XIcon}
										onClick={() => onRemove(one.personId)}
										size="small"
									/>
								}
								description={
									onList.has(one.personId) ? undefined : "不在名单上"
								}
								key={one.personId}
								title={one.name}
							/>
						))}
					</List>
				</>
			}
			nativeButton
			placement="top"
			popupProps={{ "aria-label": "已选的人" }}
			trigger="click"
		>
			<ToolbarButton
				render={<ActionIcon icon={ListIcon} size="small" title="已选的人" />}
			/>
		</Popover>
	);
}
