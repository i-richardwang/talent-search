import { Progress as BaseProgress } from "@base-ui/react/progress";
import { cn } from "#/kernel/utils";

export function Progress({
	value,
	max,
	className,
	"aria-label": label,
}: {
	value: number;
	max: number;
	className?: string;
	"aria-label": string;
}) {
	return (
		<BaseProgress.Root
			aria-label={label}
			className={cn("ui-progress", className)}
			max={max}
			value={value}
		>
			<BaseProgress.Track className="ui-progress-track">
				<BaseProgress.Indicator className="ui-progress-indicator" />
			</BaseProgress.Track>
		</BaseProgress.Root>
	);
}
