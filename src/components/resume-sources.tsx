import { useRouter } from "@tanstack/react-router";
import { useId, useState } from "react";
import { Button } from "#/components/ui/button";
import { Collapsible, CollapsibleTrigger } from "#/components/ui/collapsible";
import { confirmModal } from "#/components/ui/modal";
import { toast } from "#/components/ui/toast";

import { dropMember } from "#/server/talent-functions";

type Sources = Awaited<
	ReturnType<typeof import("#/server/resume-files").sourcesFor>
>;
export function ResumeSources({
	items,
	personId,
}: {
	items: Sources;
	personId: string;
}) {
	if (!items.length) return null;
	return (
		<section className="grid gap-2">
			<h3>简历原件</h3>
			{items.map((s) => (
				<Source key={s.id} s={s} personId={personId} />
			))}
		</section>
	);
}
function Source({ s, personId }: { s: Sources[number]; personId: string }) {
	const router = useRouter(),
		id = useId();
	const [periods, setPeriods] = useState(false);

	return (
		<div className="flex flex-wrap items-center gap-2">
			<span>
				{s.pool} · {s.filename} · {s.day} {s.uploader}
			</span>
			<Button
				size="small"
				render={
					<a href={`/api/resumes/${s.id}`} target="_blank" rel="noreferrer" />
				}
			>
				预览
			</Button>
			<Button
				size="small"
				render={<a href={`/api/resumes/${s.id}?download`} />}
			>
				下载
			</Button>
			{s.periods.length > 0 && (
				<div>
					<CollapsibleTrigger
						open={periods}
						onOpenChange={setPeriods}
						panelId={`${id}-periods`}
					>
						简历登记的任职时间
					</CollapsibleTrigger>
					<Collapsible id={`${id}-periods`} open={periods}>
						{s.periods.map((e) => (
							<p key={[e.company, e.title, e.start, e.end].join("|")}>
								{e.company} {e.title} · {e.start} 至 {e.end}
							</p>
						))}
					</Collapsible>
				</div>
			)}
			{s.latest && (
				<>
					<span>
						{[s.contacts.phone, s.contacts.email, s.contacts.wechat]
							.filter(Boolean)
							.join(" · ")}
					</span>
					{s.can_remove && (
						<Button
							size="small"
							onClick={() =>
								confirmModal({
									title: "从这个人才池移除？",
									content: `将移除这名成员在「${s.pool}」中的简历和联系方式。若其他池或人事档案仍引用此人，共享联系记录将保留。此操作无法撤销。`,
									okText: "移出人才池",
									onOk: async () => {
										try {
											await dropMember({
												data: { pool: s.pool_id, person: personId },
											});
											await router.invalidate();
										} catch (e) {
											toast.error("未能移出人才池");
											throw e;
										}
									},
								})
							}
						>
							移出人才池
						</Button>
					)}
				</>
			)}
		</div>
	);
}
