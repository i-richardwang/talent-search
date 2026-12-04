import { KeyboardIcon } from "lucide-react";
import type { ReactNode } from "react";
import { ActionIcon } from "#/components/ui/action-icon";
import { PageHeader } from "../../../-components/page-header";

export function QueryHeader({
	title,
	onHelp,
	right,
}: {
	title: string | null;
	onHelp?: () => void;
	right?: ReactNode;
}) {
	return (
		<PageHeader
			right={
				<>
					{onHelp && (
						<ActionIcon
							aria-label="快捷键"
							className="hidden pointer-fine:inline-flex"
							icon={KeyboardIcon}
							onClick={onHelp}
							size="header"
							title="快捷键"
							tooltipProps={{ hotkey: "?" }}
						/>
					)}
					{right}
				</>
			}
			title={title ?? "搜索条件"}
		/>
	);
}
