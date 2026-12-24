import "@tanstack/react-start/server-only";

export type Rejection =
	| "unreturned"
	| "invalidShape"
	| "invalidNumber"
	| "invalidScore"
	| "emptyReason"
	| "sensitiveReason"
	| "internalReason";

/** 一批及其补问合报一次，拒收按出现次数计，补问和耗尽按经历段计。 */
export type AssessmentMetrics = Partial<
	Record<
		Rejection | "reuseRejected" | "retried" | "exhausted" | "writeFailed",
		number
	>
>;

type Observer = (counts: AssessmentMetrics) => void;
let observer: Observer | null = null;

export function observeAssessments(next: Observer | null) {
	observer = next;
}

export function logAssessment(counts: AssessmentMetrics) {
	console.info(JSON.stringify({ event: "assessment", ...counts }));
}

export function reportAssessment(counts: AssessmentMetrics) {
	try {
		if (observer && Object.keys(counts).length) observer(counts);
	} catch {
		console.error("核验计数未能送出");
	}
}
