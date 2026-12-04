import { useLayoutEffect, useRef, useState } from "react";
import {
	type ComponentSizing,
	editUnit,
	numericTokens,
	type SizeTier,
	TIER_LABEL,
} from "../../shared/tokens/registry";
import { usePreviewState, useTokenNumber } from "../state";

export function SizeReading({
	group,
	tier,
}: {
	group: ComponentSizing;
	tier: SizeTier;
}) {
	const read = useTokenNumber();
	return (
		<>
			{numericTokens(group)
				.filter((token) => token.size === undefined || token.size === tier)
				.map((token) => (
					<span key={token.key}>
						{token.label} {read(token.key)}
						{editUnit(token)}
					</span>
				))}
		</>
	);
}

export function useMeasured<Reading>(
	measure: (root: HTMLElement) => Reading | undefined,
) {
	// 订阅预览状态，确保令牌变更引起 DOM 尺寸变化时触发重新测量
	usePreviewState();
	const ref = useRef<HTMLDivElement>(null);
	const [reading, setReading] = useState<Reading>();
	useLayoutEffect(() => {
		const root = ref.current;
		if (!root) return;
		const next = measure(root);
		setReading((prev) =>
			JSON.stringify(prev) === JSON.stringify(next) ? prev : next,
		);
	});
	return { reading, ref };
}

export const px = (value: number) => `${Math.round(value * 10) / 10}px`;

export function SizeCell({
	group,
	tier,
}: {
	group: ComponentSizing;
	tier: SizeTier;
}) {
	return (
		<div className="flex flex-col gap-0.5">
			<span className="font-mono text-xs">{tier}</span>
			<span className="flex flex-wrap gap-x-2 text-fg-tertiary text-xs tabular-nums">
				<span>{TIER_LABEL[tier]}</span>
				<SizeReading group={group} tier={tier} />
			</span>
		</div>
	);
}
