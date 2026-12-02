import { Link } from "@tanstack/react-router";
import { Maximize2Icon, MoreHorizontalIcon } from "lucide-react";
import { useState } from "react";
import type { PersonDetail, PersonOwnerSummary } from "#/search/result";
import type { ResumeSource } from "#/server/resume-files";
import { AddToPool } from "./add-to-pool";
import { copyProfileValue } from "./person-contacts";
import { NewPersonTouch } from "./person-touches";
import { usePoolPermissions } from "./pool-permissions";
import { ProfileResumeUpload } from "./resume-sources";
import { CollectToList } from "./sourcing-list-actions";
import { ActionIcon } from "./ui/action-icon";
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
import { Modal, ModalBody } from "./ui/modal";

export function PersonActions({
	person,
	owner,
	sources,
	linkToProfile = false,
	onRecordTouch,
}: {
	person: PersonDetail["person"];
	owner?: PersonOwnerSummary;
	sources: ResumeSource[];
	linkToProfile?: boolean;
	onRecordTouch?: () => void;
}) {
	const { operate } = usePoolPermissions();
	const canOperate = operate && person.talentType === "外部候选人";
	const [touchOpen, setTouchOpen] = useState(false);
	const [upload, setUpload] = useState(false);
	const empId = person.empId;
	const canUpload = canOperate && sources.some((source) => source.latest);

	function menu(openPool?: () => Promise<void>) {
		const items: DropdownItem[] = [];
		if (openPool)
			items.push({
				key: "pool",
				label: "加入其他人才池",
				onClick: openPool,
			});
		if (canUpload)
			items.push({
				key: "upload",
				label: "上传新版简历",
				onClick: () => setUpload(true),
			});
		if (empId)
			items.push({
				key: "employee-id",
				label: "复制工号",
				onClick: () => copyProfileValue(empId, "工号"),
			});
		items.push({
			key: "profile-link",
			label: "复制档案链接",
			onClick: () =>
				copyProfileValue(
					`${window.location.origin}/p/${encodeURIComponent(person.personId)}`,
					"档案链接",
				),
		});
		return (
			<DropdownMenuRoot>
				<DropdownMenuTrigger>
					<ActionIcon
						icon={MoreHorizontalIcon}
						size="small"
						title="档案更多操作"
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

	return (
		<div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
			{canOperate && (
				<Button
					onClick={onRecordTouch ?? (() => setTouchOpen(true))}
					size="small"
					type="primary"
				>
					登记联系
				</Button>
			)}
			<CollectToList
				people={[person.personId]}
				buttonType={canOperate ? "fill" : "primary"}
			/>
			{canOperate ? (
				<AddToPool
					label="加入其他人才池"
					memberships={person.pools}
					people={[person.personId]}
					trigger={menu}
				/>
			) : (
				menu()
			)}
			{linkToProfile && (
				<ActionIcon
					icon={Maximize2Icon}
					render={
						<Link to="/p/$personId" params={{ personId: person.personId }} />
					}
					size="small"
					title="打开完整档案"
				/>
			)}
			{canOperate && !onRecordTouch && (
				<Modal
					open={touchOpen}
					title={`登记联系 · ${person.name}`}
					onCancel={() => setTouchOpen(false)}
				>
					<ModalBody>
						<NewPersonTouch
							owner={owner}
							personId={person.personId}
							onClose={() => setTouchOpen(false)}
						/>
					</ModalBody>
				</Modal>
			)}
			{canUpload && upload && (
				<ProfileResumeUpload
					items={sources}
					afterClose={() => setUpload(false)}
				/>
			)}
		</div>
	);
}
