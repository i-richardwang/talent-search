import { Hotkey } from "#/components/ui/hotkey";
import { Modal, ModalBody } from "#/components/ui/modal";
import { Text } from "#/components/ui/text";
import type { SearchMode } from "#/server/turn";

type Key = { keys: string; title: string; desc: string };

/** 「/」把光标放进改查询的地方：AI 搜索是右栏的输入框，关键词是「经历或技能」。 */
const EDIT_KEY: Record<SearchMode, Key> = {
	conversation: {
		desc: "光标移到右栏的输入框",
		keys: "/",
		title: "修改需求",
	},
	keyword: {
		desc: "光标移到「经历或技能」",
		keys: "/",
		title: "改关键词",
	},
};

/** AI 问你要哪种理解时按数字选：只有 AI 搜索会问。 */
const CHOOSE_KEY: Key = {
	desc: "AI 问你要哪种理解时，按选项前的数字",
	keys: "1",
	title: "选一项",
};

const KEYS: Key[] = [
	{ desc: "也可以按 J、K", keys: "up+down", title: "切换员工" },
	{ desc: "选中或取消正在看的这个人", keys: "space", title: "选择或取消" },
	{
		desc: "按住 Shift 点选择框，选中上次点过的人到这个人之间的所有人",
		keys: "shift",
		title: "连续选择",
	},
	{ desc: "没有打开详情时，清空已选的人", keys: "esc", title: "关闭详情" },
	{ desc: "打开这张列表", keys: "?", title: "快捷键" },
];

/**
 * 快捷键列表，按「?」打开；按键由 `-lib/keyboard-flow.ts` 处理。
 * `editable` 为假时这条链改不了查询（对话的链没配 AI 服务），不列「/」。
 */
export function KeyHelp({
	mode,
	editable,
	open,
	onClose,
}: {
	mode: SearchMode;
	editable: boolean;
	open: boolean;
	onClose: () => void;
}) {
	return (
		<Modal onCancel={onClose} open={open} title="快捷键">
			<ModalBody className="flex flex-col gap-8 pt-6">
				{[
					...(editable ? [EDIT_KEY[mode]] : []),
					...(mode === "conversation" ? [CHOOSE_KEY] : []),
					...KEYS,
				].map((key) => (
					<div className="flex items-start gap-4" key={key.title}>
						<div className="flex min-w-0 flex-1 flex-col gap-1">
							<Text>{key.title}</Text>
							<Text size="xs" type="tertiary">
								{key.desc}
							</Text>
						</div>
						<Hotkey keys={key.keys} size="large" />
					</div>
				))}
			</ModalBody>
		</Modal>
	);
}
