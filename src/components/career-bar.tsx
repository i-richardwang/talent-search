import { placeOf } from "#/capabilities/search/result";
import { EVIDENCE_FILL } from "#/components/evidence-dot";
import { duration, period } from "#/kernel/format";
import { cn } from "#/kernel/utils";

interface CareerSpan {
	id: number;
	kind: string;
	startDate: string;
	endDate: string | null;
	months: number;
	company: string;
	department: string;
	title: string;
}

const LANE_H = 10;
const LANE_GAP = 4;
const MISS_H = 4;
const SEAM = 2;
const MIN_EVIDENCE_W = 8;
const MIN_W = 4;

/** 入职标记距两端过近时隐藏文字标签，避免与首尾年份重叠。 */
const LABEL_SAFE = 0.16;

export function ym(date: string) {
	const [y = "0", m = "1"] = date.split("-");
	return Number(y) * 12 + Number(m) - 1;
}

export function packLanes(spans: { start: number; end: number }[]): number[] {
	const laneEnds: number[] = [];
	const order = spans
		.map((s, i) => ({ ...s, i }))
		.sort((a, b) => a.start - b.start || a.i - b.i);
	const lanes = new Array<number>(spans.length).fill(0);
	for (const s of order) {
		let lane = laneEnds.findIndex((end) => end <= s.start);
		if (lane < 0) lane = laneEnds.length;
		laneEnds[lane] = s.end;
		lanes[s.i] = lane;
	}
	return lanes;
}

export function CareerBar({
	rows,
	counted,
	hireDate,
}: {
	rows: readonly CareerSpan[];
	counted: ReadonlySet<number>;
	hireDate: string | null;
}) {
	if (rows.length === 0) return null;

	const now = new Date().toISOString().slice(0, 10);
	const spans = rows.map((x) => ({
		start: ym(x.startDate),
		end: ym(x.endDate ?? now),
	}));
	const from = Math.min(...spans.map((s) => s.start));
	const to = Math.max(...spans.map((s) => s.end));
	const endLabel = rows.some((row) => row.endDate === null)
		? "至今"
		: Math.floor(to / 12);
	// 同月起止的经历也保留 1 个月宽度，避免除零。
	const span = Math.max(to - from, 1);
	const pct = (months: number) => (months / span) * 100;

	const lanes = packLanes(spans);
	const laneCount = Math.max(...lanes) + 1;
	const height = laneCount * LANE_H + (laneCount - 1) * LANE_GAP;

	const hire = hireDate ? ym(hireDate) : null;
	const hireAt = hire !== null && hire > from && hire < to ? hire : null;
	const hireFrac = hireAt === null ? 0 : (hireAt - from) / span;
	const showHireLabel =
		hireAt !== null && hireFrac > LABEL_SAFE && hireFrac < 1 - LABEL_SAFE;

	return (
		<figure className="mb-4">
			<div className="relative" style={{ height }}>
				{rows.map((x, i) => {
					const hit = counted.has(x.id);
					const s = spans[i];
					if (!s) return null;
					const laneTop = (lanes[i] ?? 0) * (LANE_H + LANE_GAP);
					return (
						<button
							aria-label={`${placeOf(x)} ${x.title}，${period(x.startDate, x.endDate)}，${duration(x.months)}${hit ? "，与本次条件相关" : ""}`}
							className={cn(
								"absolute rounded-xs after:absolute after:-inset-x-1 after:-inset-y-4 after:content-['']",
								hit ? EVIDENCE_FILL : "bg-fill",
							)}
							key={x.id}
							onClick={() =>
								document
									.getElementById(`exp-${x.id}`)
									?.scrollIntoView({ block: "center", behavior: "smooth" })
							}
							style={{
								left: `${pct(s.start - from)}%`,
								width: `calc(${pct(Math.max(s.end - s.start, 1))}% - ${SEAM}px)`,
								minWidth: hit ? MIN_EVIDENCE_W : MIN_W,
								top: hit ? laneTop : laneTop + (LANE_H - MISS_H) / 2,
								height: hit ? LANE_H : MISS_H,
							}}
							type="button"
						/>
					);
				})}

				{hireAt !== null && (
					<span
						aria-hidden="true"
						className="absolute top-0 bottom-0 w-px bg-fg"
						style={{ left: `${hireFrac * 100}%` }}
					/>
				)}
			</div>

			<figcaption className="relative mt-1.5 h-4 text-fg-secondary text-xs tabular-nums">
				<span className="absolute left-0">{Math.floor(from / 12)}</span>
				{showHireLabel && hireAt !== null && (
					<span
						className="-translate-x-1/2 absolute whitespace-nowrap"
						style={{ left: `${hireFrac * 100}%` }}
					>
						入职 {Math.floor(hireAt / 12)}
					</span>
				)}
				<span className="absolute right-0">{endLabel}</span>
			</figcaption>
		</figure>
	);
}
