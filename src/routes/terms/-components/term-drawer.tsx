import { Link } from "@tanstack/react-router";
import { ListRestartIcon } from "lucide-react";
import type { TermDetail } from "#/capabilities/corpus/terms";
import {
	DETAIL_LABEL_WIDTH,
	DetailDrawer,
	DetailSection,
} from "#/components/detail-drawer";
import { StatusBadge } from "#/components/status-badge";
import { ActionIcon } from "#/components/ui/action-icon";
import { Descriptions, DescriptionsItem } from "#/components/ui/descriptions";
import {
	type DropdownItem,
	DropdownMenuPopup,
	DropdownMenuPortal,
	DropdownMenuPositioner,
	DropdownMenuRoot,
	DropdownMenuTrigger,
	renderDropdownMenuItems,
} from "#/components/ui/dropdown-menu";
import { List, ListItem } from "#/components/ui/list";
import { TextLink } from "#/components/ui/text-link";
import { integer } from "#/kernel/format";
import type { Rejudge } from "#/kernel/task";

export function TermRecord({
	term,
	close,
	rejudge,
}: {
	term: TermDetail;
	close: () => void;
	rejudge?: (scope: Rejudge) => void;
}) {
	return (
		<DetailDrawer
			close={close}
			extra={rejudge && <RejudgeMenu rejudge={rejudge} term={term} />}
			title={term.canonical}
		>
			<Descriptions labelWidth={DETAIL_LABEL_WIDTH}>
				<DescriptionsItem label="人数">
					<span className="tabular-nums">{integer(term.people)}</span>
					<span className="text-fg-secondary">
						{term.excluded ? " 人" : " 人（含细分）"}
					</span>
				</DescriptionsItem>
				{rejudge && (term.pending || term.excluded) && (
					<DescriptionsItem label="判定">
						{term.pending ? (
							<StatusBadge tone="pending">等待判定</StatusBadge>
						) : (
							"不是能力，不出现在筛选和候选词里"
						)}
					</DescriptionsItem>
				)}
				{term.parent && (
					<DescriptionsItem label="属于">
						<TermLink
							people={term.parent.people}
							word={term.parent.canonical}
						/>
					</DescriptionsItem>
				)}
				{term.aliases.length > 0 && (
					<DescriptionsItem label="其他写法">
						{term.aliases.join("、")}
					</DescriptionsItem>
				)}
			</Descriptions>
			{term.children.length > 0 && (
				<DetailSection title="细分">
					<List>
						{term.children.map((child) => (
							<ListItem
								extra={
									<span className="tabular-nums">
										{integer(child.people)} 人
									</span>
								}
								key={child.canonical}
								render={termRoute(child.canonical)}
								title={child.canonical}
							/>
						))}
					</List>
				</DetailSection>
			)}
		</DetailDrawer>
	);
}

function RejudgeMenu({
	term,
	rejudge,
}: {
	term: TermDetail;
	rejudge: (scope: Rejudge) => void;
}) {
	const item = (key: string, label: string, branch: boolean): DropdownItem => ({
		key,
		label,
		onClick: () => rejudge({ branch, scope: "term", word: term.canonical }),
	});
	const items = [item("term", "重新判定这一项", false)];
	if (term.children.length > 0)
		items.push(item("branch", "连同细分一起重新判定", true));
	return (
		<DropdownMenuRoot>
			<DropdownMenuTrigger>
				<ActionIcon aria-label="重新判定" icon={ListRestartIcon} />
			</DropdownMenuTrigger>
			<DropdownMenuPortal>
				<DropdownMenuPositioner>
					<DropdownMenuPopup>
						{renderDropdownMenuItems(items)}
					</DropdownMenuPopup>
				</DropdownMenuPositioner>
			</DropdownMenuPortal>
		</DropdownMenuRoot>
	);
}

function termRoute(word: string) {
	return (
		<Link
			from="/terms/$word"
			params={{ word }}
			search={(prev) => prev}
			to="/terms/$word"
		/>
	);
}

function TermLink({ word, people }: { word: string; people: number }) {
	return (
		<TextLink render={termRoute(word)}>
			{word}
			<span className="ms-2 text-fg-secondary tabular-nums">
				{integer(people)}
			</span>
		</TextLink>
	);
}
