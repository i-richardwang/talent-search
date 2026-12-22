import type { OwnerMutation, TouchTakeover } from "#/kernel/candidates";
import type { Touch } from "#/kernel/touch";
import type { Submitted } from "#/kernel/workspace-ops";
import { recordTouch, setPersonOwner } from "#/surfaces/rpc/talent-functions";
import { confirmModal } from "./ui/modal";

const confirmTakeover = (reason: string) =>
	new Promise<boolean>((resolve) =>
		confirmModal({
			content: reason,
			okText: "接手",
			onCancel: () => resolve(false),
			onOk: () => resolve(true),
			title: "接手跟进？",
		}),
	);

/** 要不要先确认由服务端当场判定：需要时弹窗说明，用户同意后带着那份 digest 再交；放弃返回 null。 */
async function submitConfirmed<R>(
	submit: (digest?: string) => Promise<Submitted<R>>,
): Promise<{ result: R } | null> {
	let outcome = await submit();
	while (outcome.needsConfirm) {
		if (!(await confirmTakeover(outcome.reason))) return null;
		outcome = await submit(outcome.digest);
	}
	return { result: outcome.result };
}

/** 返回 false 表示用户在确认接手时放弃了，什么都没有保存。 */
export async function saveTouch(
	person: string,
	touch: Touch,
	takeover?: TouchTakeover,
) {
	const saved = await submitConfirmed((digest) =>
		recordTouch({ data: { digest, person, takeover, touch } }),
	);
	return saved !== null;
}

/** 返回 null 表示用户在确认接手时放弃了，跟进人没有变。 */
export async function changeOwner(mutation: OwnerMutation) {
	const changed = await submitConfirmed((digest) =>
		setPersonOwner({ data: { digest, mutation } }),
	);
	return changed?.result ?? null;
}

export async function assignOwners(people: string[], toUserId: string | null) {
	const changed = await changeOwner({ action: "assign", people, toUserId });
	return changed ?? { skipped: people.length, updated: 0 };
}
