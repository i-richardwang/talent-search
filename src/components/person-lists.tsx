import { Link, useRouter } from "@tanstack/react-router";
import type { personLists } from "#/server/sourcing-lists";
import { applyList, CollectToList } from "./sourcing-list-actions";
import { Block } from "./ui/block";
import { Button } from "./ui/button";
import { confirmModal } from "./ui/modal";
import { Tag } from "./ui/tag";

export function PersonLists({
	person,
	data,
}: {
	person: string;
	data?: Awaited<ReturnType<typeof personLists>>;
}) {
	const router = useRouter();
	const updated = () => router.invalidate();
	return (
		<div className="flex flex-col gap-2">
			<div className="flex flex-wrap items-center gap-2">
				<CollectToList key={person} people={[person]} />
				{data?.members.map((m) => (
					<Tag
						key={m.id}
						closable
						onClose={() =>
							confirmModal({
								title: `移出「${m.name}」？`,
								content: "此人在该清单中的个人备注也会删除。",
								okText: "移出",
								onOk: async () => {
									if (await applyList({ action: "remove", list: m.id, person }))
										await updated();
								},
							})
						}
					>
						{m.name}
					</Tag>
				))}
			</div>
			{data && data.matches.length > 0 && (
				<Block className="flex flex-col gap-2" variant="outlined" padding={12}>
					<h3>适配的寻访清单</h3>
					{data.matches.map((m) => (
						<div className="flex flex-wrap items-center gap-2" key={m.listId}>
							<strong>{m.listName}</strong>
							<Tag>{m.status === "matched" ? "符合条件" : "初筛命中"}</Tag>
							{m.labels.join("、")}
							{m.inList ? (
								<span>已在清单</span>
							) : (
								<Button
									size="small"
									onClick={async () => {
										if (
											await applyList({
												action: "add",
												list: m.listId,
												people: [person],
											})
										)
											await updated();
									}}
								>
									加入清单
								</Button>
							)}
							<Button
								size="small"
								render={<Link to="/s/$turnId" params={{ turnId: m.turnId }} />}
							>
								去搜索确认
							</Button>
						</div>
					))}
				</Block>
			)}
		</div>
	);
}
