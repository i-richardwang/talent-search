import { Link } from "@tanstack/react-router";
import { RotateCcwClockIcon } from "lucide-react";
import { Alert } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";

export function Earlier({ latestId }: { latestId: string }) {
	return (
		<Alert
			action={
				<Button
					render={
						<Link params={{ turnId: latestId }} search={{}} to="/s/$turnId" />
					}
					size="small"
				>
					回到最新
				</Button>
			}
			icon={RotateCcwClockIcon}
			title="你在看较早的一次结果"
			type="info"
		/>
	);
}
