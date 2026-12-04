import { type ReactNode, useState } from "react";
import { Button } from "#/components/ui/button";
import { TableCell, TableRow } from "#/components/ui/table";

export function OverlayRow({
	code,
	label,
	render,
}: {
	code: string;
	label: string;
	render: (open: boolean, close: () => void) => ReactNode;
}) {
	const [open, setOpen] = useState(false);
	return (
		<TableRow>
			<TableCell className="font-mono text-xs">{code}</TableCell>
			<TableCell className="text-fg-secondary">{label}</TableCell>
			<TableCell>
				<Button onClick={() => setOpen(true)} size="small">
					打开
				</Button>
				{render(open, () => setOpen(false))}
			</TableCell>
		</TableRow>
	);
}
