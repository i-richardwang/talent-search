import type { Judge } from "#/corpus/judgment";
import type { Assembly } from "#/server/assembly";
import type { TaskLane } from "#/server/tasks";
import { AssemblyCard } from "./assembly-card";
import { TaskCard } from "./task-card";

export function TaskBoard({
	assembly,
	lanes,
	judge,
	busy,
	onDone,
}: {
	assembly: Assembly;
	lanes: TaskLane[];
	judge: Judge;
	busy: boolean;
	onDone: () => void | Promise<void>;
}) {
	return (
		<div className="flex flex-col gap-9">
			<AssemblyCard assembly={assembly} />
			<ul className="flex flex-col gap-9">
				{lanes.map((lane) => (
					<TaskCard
						busy={busy}
						judge={judge}
						key={lane.kind}
						lane={lane}
						onDone={onDone}
					/>
				))}
			</ul>
		</div>
	);
}
