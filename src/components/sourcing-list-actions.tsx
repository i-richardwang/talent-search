import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import type { ListMutation } from "#/lib/sourcing-list";
import { loadChoices, loadLists, saveList } from "#/server/list-functions";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Form } from "./ui/form";
import { Input, TextArea } from "./ui/input";
import { Modal, ModalBody, ModalFooter } from "./ui/modal";
import { Radio, RadioGroup } from "./ui/radio";
import { toast } from "./ui/toast";

type List = Awaited<ReturnType<typeof loadLists>>[number];
export async function applyList(data: ListMutation) {
	try {
		return await saveList({ data });
	} catch {
		toast.error("清单更新失败，请刷新后重试");
		return null;
	}
}

export function ListEditor({
	list,
	done,
}: {
	list?: List;
	done: (id: string) => Promise<void>;
}) {
	const [choices, setChoices] = useState<Awaited<
		ReturnType<typeof loadChoices>
	> | null>(null);
	const [name, setName] = useState("");
	const [brief, setBrief] = useState("");
	const [root, setRoot] = useState("");
	const [loading, setLoading] = useState(false);
	const [saving, setSaving] = useState(false);
	return (
		<>
			<Button
				loading={loading}
				onClick={async () => {
					setLoading(true);
					try {
						const recent = await loadChoices();
						if (list?.root && !recent.some((x) => x.id === list.root))
							recent.unshift({ id: list.root, title: list.title });
						setChoices(recent);
						setName(list?.name ?? "");
						setBrief(list?.brief ?? "");
						setRoot(list?.root ?? "");
					} catch {
						toast.error("未能载入最近搜索");
					} finally {
						setLoading(false);
					}
				}}
			>
				{list ? "编辑清单" : "新建清单"}
			</Button>
			<Modal
				open={choices !== null}
				closable={!saving}
				title={list ? "编辑清单" : "新建清单"}
				onCancel={() => setChoices(null)}
			>
				<ModalBody className="flex flex-col gap-4">
					<Form.Field label="名称">
						<Input
							aria-label="清单名称"
							value={name}
							maxLength={80}
							onChange={(e) => setName(e.target.value)}
						/>
					</Form.Field>
					<Form.Field label="岗位或盘点说明">
						<TextArea
							value={brief}
							maxLength={1000}
							onChange={(e) => setBrief(e.target.value)}
						/>
					</Form.Field>
					<Form.Field label="关联搜索（最近 20 次）">
						<RadioGroup
							value={root}
							onChange={setRoot}
							className="flex flex-col gap-2"
						>
							<Radio value="">不关联搜索</Radio>
							{choices?.map((c) => (
								<Radio key={c.id} value={c.id}>
									{c.title}
								</Radio>
							))}
						</RadioGroup>
					</Form.Field>
				</ModalBody>
				<ModalFooter>
					<Button disabled={saving} onClick={() => setChoices(null)}>
						取消
					</Button>
					<Button
						type="primary"
						disabled={!name.trim()}
						loading={saving}
						onClick={async () => {
							setSaving(true);
							try {
								const result = await applyList(
									list
										? {
												action: "edit",
												list: list.id,
												name,
												brief,
												root: root || null,
											}
										: {
												action: "create",
												name,
												brief,
												root: root || null,
												people: [],
											},
								);
								if (result) {
									setChoices(null);
									await done(result.list);
								}
							} finally {
								setSaving(false);
							}
						}}
					>
						保存清单
					</Button>
				</ModalFooter>
			</Modal>
		</>
	);
}

export function CollectToList({
	people,
	root,
}: {
	people: string[];
	root?: string;
}) {
	const router = useRouter();
	const [options, setOptions] = useState<List[] | null>(null);
	const [target, setTarget] = useState("");
	const [name, setName] = useState("");
	const [bind, setBind] = useState(true);
	const [loading, setLoading] = useState(false);
	const [saving, setSaving] = useState(false);
	const label = people.length ? "加入清单" : "关联到寻访清单";
	return (
		<>
			<Button
				size="small"
				loading={loading}
				onClick={async () => {
					setLoading(true);
					try {
						const lists = (await loadLists()).filter(
							(l) => l.status === "active",
						);
						setOptions(lists);
						const linked =
							people.length === 0
								? lists.find((l) => l.root === root)
								: undefined;
						setTarget(linked?.id ?? lists[0]?.id ?? "");
						setName("");
						setBind(true);
					} catch {
						toast.error("未能载入寻访清单");
					} finally {
						setLoading(false);
					}
				}}
			>
				{label}
			</Button>
			<Modal
				open={options !== null}
				closable={!saving}
				onCancel={() => setOptions(null)}
				title={label}
			>
				<ModalBody className="flex flex-col gap-3">
					<RadioGroup
						aria-label="寻访清单"
						value={target}
						onChange={setTarget}
						className="flex flex-col gap-2"
					>
						{options?.map((l) => (
							<Radio key={l.id} value={l.id}>
								{l.name}
								{!people.length && l.root === root && " · 已关联当前搜索"}
							</Radio>
						))}
						<Radio value="">新建清单</Radio>
					</RadioGroup>
					{!target && (
						<>
							<Input
								aria-label="新清单名称"
								placeholder="清单名称"
								maxLength={80}
								value={name}
								onChange={(e) => setName(e.target.value)}
							/>
							{root && people.length > 0 && (
								<Checkbox checked={bind} onChange={setBind}>
									同时关联当前搜索需求
								</Checkbox>
							)}
						</>
					)}
					{target &&
						!people.length &&
						options?.some(
							(l) => l.id === target && l.root && l.root !== root,
						) && <p>保存后将替换该清单的关联搜索。</p>}
				</ModalBody>
				<ModalFooter>
					<Button disabled={saving} onClick={() => setOptions(null)}>
						取消
					</Button>
					<Button
						type="primary"
						disabled={!target && !name.trim()}
						loading={saving}
						onClick={async () => {
							setSaving(true);
							try {
								const result = await applyList(
									!target
										? {
												action: "create",
												name,
												brief: "",
												root: bind && root ? root : null,
												people,
											}
										: people.length
											? { action: "add", list: target, people }
											: { action: "link", list: target, root: root ?? null },
								);
								if (result) {
									setOptions(null);
									toast.success(
										people.length
											? [
													result.added && `已加入 ${result.added} 人`,
													result.existing && `已在清单 ${result.existing} 人`,
													result.skipped && `无权查看 ${result.skipped} 人`,
												]
													.filter(Boolean)
													.join("，")
											: "已关联搜索",
									);

									await router.invalidate();
								}
							} finally {
								setSaving(false);
							}
						}}
					>
						保存
					</Button>
				</ModalFooter>
			</Modal>
		</>
	);
}
