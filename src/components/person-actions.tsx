import { ListPlusIcon, MessageSquarePlusIcon } from "lucide-react";
import { useState } from "react";
import type { PersonDetail } from "#/search/result";
import { NewPersonTouch } from "./person-touches";
import { usePoolPermissions } from "./pool-permissions";
import { CollectToList } from "./sourcing-list-actions";
import { ActionIcon } from "./ui/action-icon";
import { Modal, ModalBody } from "./ui/modal";

/**
 * 页头右边属于这个人的两个动作：登记联系（外部候选人、这个账号能维护人才池时才有）和
 * 加入清单。上一位、下一位、展开和关闭由外壳加在后面。
 */
export function PersonActions({
	person,
	owner,
}: {
	person: PersonDetail["person"];
	owner: PersonDetail["owner"];
}) {
	const { operate } = usePoolPermissions();
	const canRecord = operate && person.talentType === "外部候选人";
	const [touchOpen, setTouchOpen] = useState(false);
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
