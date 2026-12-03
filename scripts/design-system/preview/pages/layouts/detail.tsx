import { useState } from "react";
import { PageHeader } from "#/routes/-components/page-header";
import { PersonProfilePage } from "#/routes/p/$personId";
import {
	Person,
	PersonNotFound,
	PersonPending,
} from "#/routes/s/$turnId/-components/person";
import { SidePanel } from "#/routes/s/$turnId/-components/side-panel";
import { Segmented } from "../../kit/segmented";
import { Routed } from "../../routed";
import { useSampleTouches } from "../../samples/contacts";
import { PEOPLE, resultOf } from "../../samples/people";
import {
	SAMPLE_EXTERNAL_PERSON,
	SAMPLE_TODAY,
	samplePerson,
} from "../../samples/person";
import { LATEST_TURN_ID } from "../../samples/thread";
import { Shell } from "./home";

/*
 * 人的详情：搜索右栏（`src/routes/s/$turnId/-components/person.tsx` 的详情、换人途中、
 * 找不到）和完整档案（`src/routes/p/$personId.tsx`），数据用样例里的在职员工与外部候选人。
 * 搜索结果页那一页的右栏也用这里的 `PersonPane`。
 */

/** 样例里一个人在搜索右栏里的详情；工号不在样例里就是找不到。 */
export function PersonPane({ personId }: { personId: string }) {
	const touches = useSampleTouches();
	const data = samplePerson(personId, touches);
	if (!data) return <PersonNotFound />;
	return (
		<Person
			data={data}
			evidence={resultOf(personId)?.evidence ?? []}
			today={SAMPLE_TODAY}
			turnIds={[LATEST_TURN_ID]}
		/>
	);
}

type State = "loaded" | "profile" | "pending" | "missing";

const CANDIDATES = [...PEOPLE, SAMPLE_EXTERNAL_PERSON];

/**
 * 在产品外壳里预览搜索右栏及完整档案，页头可切换预览状态。
 */
export function DetailPage() {
	const [personId, setPersonId] = useState(SAMPLE_EXTERNAL_PERSON.personId);
	const [state, setState] = useState<State>("loaded");
	const touches = useSampleTouches();
	const data = samplePerson(personId, touches);
	return (
		<Routed url={`/s/${LATEST_TURN_ID}/p/${personId}`}>
			<Shell>
				<PageHeader
					right={
						<div className="flex flex-wrap items-center gap-2">
							<Segmented<State>
								aria-label="状态"
								onChange={setState}
								options={[
									{ label: "搜索右栏", value: "loaded" },
									{ label: "完整档案", value: "profile" },
									{ label: "换人途中", value: "pending" },
									{ label: "找不到", value: "missing" },
								]}
								size="small"
								value={state}
							/>
							<Segmented<string>
								aria-label="候选人"
								onChange={setPersonId}
								options={CANDIDATES.map((e) => ({
									label: e.name,
									value: e.personId,
								}))}
								size="small"
								value={personId}
							/>
						</div>
					}
					title="人的详情"
				/>
				{state === "profile" && data ? (
					<PersonProfilePage data={data} key={personId} today={SAMPLE_TODAY} />
				) : (
					<div className="flex min-h-0 flex-1 justify-center">
						<SidePanel
							conversation={null}
							detail={
								state === "loaded" ? (
									<PersonPane personId={personId} />
								) : state === "pending" ? (
									<PersonPending />
								) : (
									<PersonNotFound />
								)
							}
						/>
					</div>
				)}
			</Shell>
		</Routed>
	);
}
