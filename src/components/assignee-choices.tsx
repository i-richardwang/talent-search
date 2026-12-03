import { useEffect, useEffectEvent, useState } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { ScrollArea } from "./ui/scroll-area";
import { Text } from "./ui/text";

type Colleague = { id: string; name: string };

/** 列表属于本次打开的选择器，收起或切换对象后丢弃迟到的应答。 */
export function AssigneeChoices({
	load,
	exclude,
	onSelect,
	disabled,
}: {
	load: () => Promise<Colleague[]>;
	exclude: string | null;
	onSelect: (c: Colleague) => Promise<void>;
	disabled: boolean;
}) {
	const [choices, setChoices] = useState<Colleague[] | null>(null);
	const [error, setError] = useState("");
	const [query, setQuery] = useState("");
	const fetchChoices = useEffectEvent(load);
	useEffect(() => {
		let current = true;
		fetchChoices().then(
			(rows) => {
				if (current) setChoices(rows);
			},
			(e) => {
				if (current)
					setError(e instanceof Error ? e.message : "未能加载同事列表");
			},
		);
		return () => {
			current = false;
		};
	}, []);
	if (error || choices === null)
		return (
			<Text size="xs" type="secondary">
				{error || "正在载入同事列表…"}
			</Text>
		);
	const colleagues = choices.filter((c) => c.id !== exclude);
	const matches = colleagues.filter((c) =>
		c.name.toLowerCase().includes(query.trim().toLowerCase()),
	);
	return (
		<>
			{colleagues.length > 4 && (
				<Input
					aria-label="筛选同事"
					placeholder="搜索同事姓名"
					size="small"
					value={query}
					onChange={(e) => setQuery(e.target.value)}
				/>
			)}
			<ScrollArea className="max-h-40" scrollFade>
				<div className="flex flex-col items-start gap-0.5">
					{matches.length ? (
						matches.map((c) => (
							<Button
								size="small"
								type="text"
								disabled={disabled}
								onClick={() => onSelect(c)}
								key={c.id}
							>
								{c.name}
							</Button>
						))
					) : (
						<Text size="xs" type="tertiary">
							{query.trim() ? "没有匹配的同事" : "暂无可分配的同事"}
						</Text>
					)}
				</div>
			</ScrollArea>
		</>
	);
}
