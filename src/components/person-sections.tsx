import { type ReactNode, useState } from "react";
import type { PersonDetail } from "#/search/result";
import type { TouchEntry } from "#/server/person-touches";
import { PersonTouches, type TouchEditor } from "./person-touches";
import { usePoolPermissions } from "./pool-permissions";
import { CollectToList } from "./sourcing-list-actions";
import { Button } from "./ui/button";
import { Tabs } from "./ui/tabs";

export function PersonSections({
	person,
	touches,
	hasSources,
	career,
	files,
}: {
	person: PersonDetail["person"];
	touches: TouchEntry[];
	hasSources: boolean;
	career: ReactNode;
	files: ReactNode;
}) {
	const { operate } = usePoolPermissions();
	const external = person.talentType === "外部候选人";
	const [tab, setTab] = useState("career");
	const [editor, setEditor] = useState<TouchEditor>(null);
	const items = [
		{ key: "career", label: "履历" },
		...(external || touches.length
			? [{ key: "touches", label: `联系记录 · ${touches.length}` }]
			: []),
		{ key: "files", label: external || hasSources ? "清单与原件" : "寻访清单" },
	];
	return (
		<>
			<div className="flex items-center gap-2">
				<CollectToList people={[person.personId]} />
				{external && operate && (
					<Button
						size="small"
						disabled={
							typeof editor === "number" ||
							(editor === "new" && tab === "touches")
						}
						onClick={() => {
							setTab("touches");
							setEditor("new");
						}}
					>
						登记联系
					</Button>
				)}
			</div>
			<Tabs items={items} activeKey={tab} onChange={setTab} />
			{tab === "career" && career}
			{tab === "files" && files}
			{(tab === "touches" || editor !== null) && (
				<div hidden={tab !== "touches"}>
					<PersonTouches
						person={person}
						items={touches}
						editor={operate && external ? editor : null}
						edit={setEditor}
					/>
				</div>
			)}
		</>
	);
}
