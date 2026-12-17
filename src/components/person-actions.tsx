import { ListPlusIcon, MessageSquarePlusIcon } from "lucide-react";
import { useState } from "react";
import type { PersonDetail } from "#/capabilities/search/result";
import { NewPersonTouch } from "./person-touches";
import { CollectToList } from "./sourcing-list-actions";
import { ActionIcon } from "./ui/action-icon";
import { Modal, ModalBody } from "./ui/modal";
import { useViewerPermissions } from "./viewer-permissions";

export function PersonActions({
	person,
	owner,
}: {
	person: PersonDetail["person"];
	owner: PersonDetail["owner"];
}) {
	const { abilities } = useViewerPermissions();
	const canRecord =
		abilities["pool:operate"] && person.talentType === "外部候选人";
	const canCollect = abilities["list:write"];
	const [touchOpen, setTouchOpen] = useState(false);
	if (!canRecord && !canCollect) return null;
	return (
		<>
			{canRecord && (
				<ActionIcon
					icon={MessageSquarePlusIcon}
					onClick={() => setTouchOpen(true)}
					size="header"
					title="登记联系"
				/>
			)}
			{canCollect && (
				<CollectToList
					people={[person.personId]}
					trigger={(open, loading) => (
						<ActionIcon
							disabled={loading}
							icon={ListPlusIcon}
							onClick={open}
							size="header"
							title="加入清单"
						/>
					)}
				/>
			)}
			{canRecord && (
				<Modal
					onCancel={() => setTouchOpen(false)}
					open={touchOpen}
					title={`登记联系 · ${person.name}`}
				>
					<ModalBody>
						<NewPersonTouch
							onClose={() => setTouchOpen(false)}
							owner={owner}
							personId={person.personId}
						/>
					</ModalBody>
				</Modal>
			)}
		</>
	);
}
