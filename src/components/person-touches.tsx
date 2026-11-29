import { useRouter } from "@tanstack/react-router";
import { useId, useState } from "react";
import { Button } from "#/components/ui/button";
import { Collapsible, CollapsibleTrigger } from "#/components/ui/collapsible";
import { confirmModal } from "#/components/ui/modal";
import { toast } from "#/components/ui/toast";
import { type Touch, touchSchema } from "#/ingestion/touch";
import { localDate } from "#/lib/format";
import type { PersonDetail } from "#/search/result";
import type { TouchEntry } from "#/server/person-touches";
import { recordTouch, reviseTouch } from "#/server/talent-functions";
import { emptyTouch, TouchFields } from "./touch-fields";

export function PersonTouches({
	person,
	items,
}: {
	person: PersonDetail["person"];
	items: TouchEntry[];
}) {
	const router = useRouter();
	const panel = useId();
	const [adding, setAdding] = useState(false);
	const candidate = person.talentType === "外部候选人";
	if (!candidate && !items.length) return null;
	return (
		<section className="grid gap-3">
			<h3>联系记录</h3>
			{candidate && (
				<>
					<CollapsibleTrigger
						panelId={panel}
						open={adding}
						onOpenChange={setAdding}
					>
						登记联系
					</CollapsibleTrigger>
					<Collapsible id={panel} open={adding}>
						<TouchForm
							save={async (touch) => {
								await recordTouch({ data: { person: person.personId, touch } });
								setAdding(false);
								await router.invalidate();
							}}
						/>
					</Collapsible>
				</>
			)}
			{items.map((entry) => (
				<ContactRecord key={entry.id} entry={entry} />
			))}
		</section>
	);
}
function TouchForm({
	initial,
	save,
}: {
	initial?: Touch;
	save: (value: Touch) => Promise<void>;
}) {
	const [value, setValue] = useState<Touch>(
		() =>
			initial ?? {
				...emptyTouch,
				touched: localDate(new Date()),
			},
	);
	const contact = touchSchema.safeParse(value);
	const [saving, setSaving] = useState(false);
	return (
		<div className="grid gap-2">
			<TouchFields
				error={contact.error?.issues[0]?.message}
				value={value}
				onChange={setValue}
			/>
			<Button
				size="small"
				disabled={saving || !contact.success}
				onClick={async () => {
					try {
						setSaving(true);
						await save(value);
						toast.success("接触记录已保存");
					} catch {
						toast.error("接触记录未保存");
					} finally {
						setSaving(false);
					}
				}}
			>
				{!initial ? "保存联系记录" : "保存修改"}
			</Button>
		</div>
	);
}
function ContactRecord({ entry }: { entry: TouchEntry }) {
	const { touch } = entry;
	const router = useRouter();
	const [editing, setEditing] = useState(false);
	async function revise(touch: Touch | null) {
		await reviseTouch({ data: { id: entry.id, touch } });
		setEditing(false);
		await router.invalidate();
	}
	return (
		<article className="grid gap-1">
			<p>
				{entry.author} ·{" "}
				{touch.touched ?? `接触日期未填，登记于 ${entry.created}`}
			</p>
			{touch.intent && <p>求职状态 · {touch.intent}</p>}
			{touch.nextFollowUp && <p>下次跟进 · {touch.nextFollowUp}</p>}
			{touch.notes && <p className="whitespace-pre-wrap">{touch.notes}</p>}
			{entry.canEdit && (
				<div className="flex gap-2">
					<Button size="small" onClick={() => setEditing(!editing)}>
						{editing ? "取消修改" : "修改记录"}
					</Button>
					<Button
						size="small"
						onClick={() =>
							confirmModal({
								title: "删除这条接触记录？",
								content: `${entry.author} 登记的这条记录将被删除，此操作无法撤销。`,
								okText: "删除记录",
								onOk: async () => {
									try {
										await revise(null);
									} catch (e) {
										toast.error("接触记录未删除");
										throw e;
									}
								},
							})
						}
					>
						删除记录
					</Button>
				</div>
			)}
			{editing && <TouchForm initial={touch} save={revise} />}
		</article>
	);
}
