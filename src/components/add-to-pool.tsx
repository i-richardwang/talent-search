import { useRouter } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { addMember, poolOptions } from "#/server/talent-functions";
import { Button } from "./ui/button";
import { Modal, ModalBody, ModalFooter } from "./ui/modal";
import { Radio, RadioGroup } from "./ui/radio";
import { toast } from "./ui/toast";
export function AddToPool({
	people,
	internal = 0,
	memberships = [],
	label = "加入人才池",
	trigger,
}: {
	people: string[];
	internal?: number;
	label?: string;
	memberships?: string[];
	trigger?: (open: () => Promise<void>, loading: boolean) => ReactNode;
}) {
	const router = useRouter();
	const [options, setOptions] = useState<{ id: string; name: string }[] | null>(
		null,
	);
	const [target, setTarget] = useState("");
	const [busy, setBusy] = useState(false);
	async function open() {
		if (busy) return;
		setBusy(true);
		try {
			const available = (await poolOptions()).filter(
				(p) => !memberships.includes(p.name),
			);
			setOptions(available);
			setTarget(available[0]?.id ?? "");
		} catch {
			toast.error("未能载入人才池");
		} finally {
			setBusy(false);
		}
	}
	async function save() {
		setBusy(true);
		try {
			const { added, existing, skipped } = await addMember({
				data: { people, pool: target },
			});
			setOptions(null);
			toast.success(
				[
					added && `已加入 ${added} 人`,
					existing && `已在池中 ${existing} 人`,
					internal + skipped && `跳过 ${internal + skipped} 人`,
				]
					.filter(Boolean)
					.join("，"),
			);
			await router.invalidate();
		} catch {
			toast.error("未能完成人才池更新");
		} finally {
			setBusy(false);
		}
	}
	return (
		<>
			{trigger ? (
				trigger(open, busy && options === null)
			) : (
				<Button size="small" loading={busy && options === null} onClick={open}>
					{label}
				</Button>
			)}
			<Modal
				open={options !== null}
				closable={!busy}
				onCancel={() => setOptions(null)}
				title={label}
			>
				<ModalBody className="flex flex-col gap-3">
					{internal > 0 && <p>已选的 {internal} 名在职员工将跳过。</p>}
					{options?.length === 0 ? (
						<p>没有其他可加入的人才池。</p>
					) : (
						<RadioGroup
							aria-label="目标人才池"
							disabled={busy}
							value={target}
							onChange={setTarget}
							className="flex flex-col gap-2"
						>
							{options?.map((p) => (
								<Radio key={p.id} value={p.id}>
									{p.name}
								</Radio>
							))}
						</RadioGroup>
					)}
				</ModalBody>
				<ModalFooter>
					<Button disabled={busy} onClick={() => setOptions(null)}>
						取消
					</Button>
					<Button
						disabled={!target}
						loading={busy}
						type="primary"
						onClick={save}
					>
						加入
					</Button>
				</ModalFooter>
			</Modal>
		</>
	);
}
