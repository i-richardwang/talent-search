import "@tanstack/react-start/server-only";
import { saveVerdicts } from "#/capabilities/search/judged";
import {
	loadVerificationPlan,
	type VerificationPlan,
} from "#/capabilities/search/verify";
import { concurrently } from "#/kernel/concurrent";
import {
	aggregatePersonVerification,
	type PersonVerification,
} from "#/kernel/search/verification";
import { resolveEndpoint, verificationConcurrency } from "#/platform/ai/router";
import { assessPersonCondition } from "./assess";

type Watch = {
	signal?: AbortSignal;
	onPerson?: (result: PersonVerification) => void;
};

export async function verifySearchPeople(
	ownerId: string,
	turnId: string,
	personIds: readonly string[],
	watch: Watch = {},
) {
	const plan = await loadVerificationPlan(ownerId, turnId, personIds);
	if (!plan?.ready) return null;
	return verifyPlan(plan, watch);
}

export async function verifyPlan(
	plan: VerificationPlan,
	{ signal, onPerson }: Watch,
) {
	const counts = { verified: 0, cached: 0, failed: 0 };
	const work = [];
	for (const person of plan.people) {
		if (signal?.aborted) return counts;
		if (person.claims.some((c) => c.pending.length)) work.push(person);
		else {
			counts.cached++;
			onPerson?.(aggregatePersonVerification(person.personId, person.claims));
		}
	}
	await concurrently(
		work,
		verificationConcurrency().people,
		async ({ personId, claims }) => {
			if (signal?.aborted) return;
			const stop = new AbortController();
			const timer = setTimeout(
				() => stop.abort(),
				resolveEndpoint("assess").timeoutMs * 2,
			);
			const abort = signal
				? AbortSignal.any([signal, stop.signal])
				: stop.signal;
			let person: PersonVerification;
			try {
				const answers = await Promise.all(
					claims.map(async (c) => {
						if (!c.pending.length) return [];
						const results = await assessPersonCondition(
							{
								label: c.label,
								criterion: c.criterion,
								segments: c.pending.map((p) => p.segmentText),
								redact: c.pending[0]?.redact,
							},
							abort,
						);
						return c.pending.map(({ experienceId, content }, i) => {
							const result = results[i];
							if (!result) throw new Error("缺少核验结果");
							return { experienceId, content, criterion: c.criterion, result };
						});
					}),
				);
				abort.throwIfAborted();
				clearTimeout(timer);
				const entries = answers.flat();
				const saved = await saveVerdicts(
					entries.map(({ content, criterion, result }) => ({
						content,
						criterion,
						...result,
					})),
					plan.version,
				);
				for (const [i, entry] of entries.entries())
					entry.result = saved[i] ?? entry.result;
				const completed = claims.map((c, i) => {
					const byId = new Map(
						answers[i]?.map((s) => [s.experienceId, s.result]),
					);
					return {
						...c,
						segments: c.segments.map((s) => ({
							...s,
							result: s.result ?? byId.get(s.experienceId) ?? null,
						})),
					};
				});
				person = aggregatePersonVerification(personId, completed);
				counts.verified++;
			} catch {
				stop.abort();
				if (signal?.aborted) return;
				counts.failed++;
				person = {
					...aggregatePersonVerification(personId, claims),
					failed: true,
				};
			} finally {
				clearTimeout(timer);
			}
			if (!signal?.aborted) onPerson?.(person);
		},
	);
	return counts;
}
