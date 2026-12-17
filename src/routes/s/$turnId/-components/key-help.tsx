import type { SearchMode } from "#/capabilities/search/turn-store";
import { Hotkey } from "#/components/ui/hotkey";
import { Modal, ModalBody } from "#/components/ui/modal";
import { Text } from "#/components/ui/text";
import { useViewerPermissions } from "#/components/viewer-permissions";

type Key = { keys: string; title: string; desc: string };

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

const CHOOSE_KEY: Key = {
	desc: "AI 问你要哪种理解时，按选项前的数字",
	keys: "1",
	title: "选一项",
};

const SWITCH_KEY: Key = {
	desc: "也可以按 J、K",
	keys: "up+down",
	title: "切换员工",
};

const PICK_KEYS: Key[] = [
	{ desc: "选中或取消正在看的这个人", keys: "space", title: "选择或取消" },
	{
		desc: "按住 Shift 点选择框，选中上次点过的人到这个人之间的所有人",
		keys: "shift",
		title: "连续选择",
	},
];

const CLOSE_KEY = (picking: boolean): Key => ({
	desc: picking ? "没有打开详情时，清空已选的人" : "关闭正在看的详情",
	keys: "esc",
	title: "关闭详情",
});

const HELP_KEY: Key = { desc: "打开这张列表", keys: "?", title: "快捷键" };

export function KeyHelp({
	mode,
	editable,
	picking,
	open,
	onClose,
}: {
	mode: SearchMode;
	editable: boolean;
	picking: boolean;
	open: boolean;
	onClose: () => void;
}) {
	const { copilot } = useViewerPermissions();
	return (
		<Modal onCancel={onClose} open={open} title="快捷键">
			<ModalBody className="flex flex-col gap-8 pt-6">
				{[
					...(copilot
						? [{ keys: "/", title: "补充需求", desc: "光标移到 AI 助手输入框" }]
						: editable
							? [EDIT_KEY[mode]]
							: []),
					...(mode === "conversation" ? [CHOOSE_KEY] : []),
					SWITCH_KEY,
					...(picking ? PICK_KEYS : []),
					CLOSE_KEY(picking),
					HELP_KEY,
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
