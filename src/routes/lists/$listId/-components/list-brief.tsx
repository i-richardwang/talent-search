import { Link, useRouter } from "@tanstack/react-router";
import { applyListOrThrow } from "#/components/sourcing-list-actions";
import { EditableText } from "#/components/ui/editable-text";
import { Text } from "#/components/ui/text";
import { TextLink } from "#/components/ui/text-link";
import type { ListBoard } from "../-lib/list-board";

/**
 * 名单上方说这份清单在找什么：岗位说明，创建人点了就改，别人只读、没写时不画；下面一行是
 * 关联的那次搜索，创建人看到需求原话、点了回到那次搜索，协作者只看到启用条件的标签。
 */
export function ListBrief({ list }: { list: ListBoard["list"] }) {
	const router = useRouter();
	const brief = list.isOwner ? (
		<EditableText
			aria-label="岗位说明"
			maxLength={1000}
			multiline
			onChangeEnd={async (brief) => {
				await applyListOrThrow({
					action: "edit",
					brief,
					list: list.id,
					name: list.name,
					root: list.root,
				});
				await router.invalidate();
			}}
			placeholder="写下岗位说明、要找的画像或这次寻访的目标"
			size="middle"
			value={list.brief}
		/>
	) : (
		list.brief && (
			<Text as="p" className="whitespace-pre-wrap" type="secondary">
				{list.brief}
			</Text>
		)
	);
	if (!brief && !list.title) return null;
	return (
		<div className="flex max-w-3xl flex-col gap-1">
			{brief}
			{list.title && (
				<Text as="div" ellipsis={{ tooltip: true }} size="sm" type="secondary">
					关联搜索：
					{list.turn ? (
						<TextLink
							render={<Link params={{ turnId: list.turn }} to="/s/$turnId" />}
						>
							{list.title}
						</TextLink>
					) : (
						list.title
					)}
				</Text>
			)}
		</div>
	);
}
