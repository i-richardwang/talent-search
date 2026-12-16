import { RotateCwIcon, UsersIcon } from "lucide-react";
import type { AttemptFault } from "#/capabilities/search/attempt-fault";
import {
	FAULT_COPY,
	FAULT_EXIT_LABEL,
} from "#/capabilities/search/attempt-fault";
import type { Incomplete } from "#/capabilities/search/empty";
import { Alert } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import { CONTINUE_LABEL, NARROW } from "../-lib/empty-state";

export function incompleteText(incomplete: Incomplete) {
	if (incomplete.mixed) return `还有候选人待确认。${NARROW}`;
	return incomplete.above
		? `已列出 ${incomplete.above} 及以上的，更低职级的还没找完。${NARROW}`
		: `名单还没列全。${NARROW}`;
}

export function IncompleteNotice({
	incomplete,
	onContinue,
}: {
	incomplete: Incomplete;
	onContinue?: () => unknown;
}) {
	return (
		<Alert
			action={
				onContinue && (
					<Button onClick={onContinue} size="small">
						{CONTINUE_LABEL}
					</Button>
				)
			}
			icon={UsersIcon}
			title={incompleteText(incomplete)}
			type="info"
		/>
	);
}

export function NotCompleted({
	fault,
	onRetry,
}: {
	fault: AttemptFault;
	onRetry: () => unknown;
}) {
	const copy = FAULT_COPY[fault];
	return (
		<Alert
			action={
				copy.retry && (
					<Button icon={RotateCwIcon} onClick={onRetry} size="small">
						{FAULT_EXIT_LABEL.retry}
					</Button>
				)
			}
			title={`名单可能不完整：${copy.title}`}
			type="warning"
		/>
	);
}
