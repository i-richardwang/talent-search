import { cn } from "#/lib/utils";

type FilterPillOption<T extends string = string> = {
	value: T;
	label: string;
	count?: number;
};

/** 轻量无槽胶囊过滤条，与 `FilterButton` 同为 24px 高度与圆角节奏，供工具栏单行排布。 */
export function FilterPills<T extends string>({
	options,
	value,
	onChange,
	"aria-label": ariaLabel,
	className,
}: {
	options: readonly FilterPillOption<T>[];
	value: T;
	onChange: (value: T) => void;
	"aria-label": string;
	className?: string;
}) {
	return (
		<fieldset
			aria-label={ariaLabel}
			className={cn(
				"m-0 inline-flex flex-none items-center gap-0.5 border-0 p-0",
				className,
			)}
		>
			{options.map((option) => {
				const active = option.value === value;
				return (
					<button
						aria-pressed={active}
						className={cn(
							"focus-ring inline-flex h-6 flex-none cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border-0 px-2.5 text-xs leading-none transition-colors",
							active
								? "bg-fill-secondary font-medium text-fg"
								: "bg-transparent text-fg-tertiary hover:bg-fill-tertiary hover:text-fg",
						)}
						key={option.value}
						onClick={() => {
							if (!active) onChange(option.value);
						}}
						type="button"
					>
						<span>{option.label}</span>
						{option.count !== undefined && (
							<span
								className={cn(
									"tabular-nums",
									active ? "text-fg-secondary" : "text-fg-quaternary",
								)}
							>
								{option.count}
							</span>
						)}
					</button>
				);
			})}
		</fieldset>
	);
}
