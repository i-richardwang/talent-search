import type { Judge } from "#/corpus/judgment";
import type { TaskLane } from "#/server/tasks";
import { TaskCard } from "./task-card";

export function TaskBoard({
	lanes,
	judge,
	busy,
	onDone,
}: {
	lanes: TaskLane[];
	judge: Judge;
	busy: boolean;
	onDone: () => void | Promise<void>;
}) {
	return (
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
	);
}
