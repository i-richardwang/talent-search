import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { assistTouch, touchDraftRequest } from "#/agents/workspace/touch-draft";
import { runCommand } from "#/capabilities/executor";
import { decisionSchema } from "#/capabilities/ingestion/decision";
import { candidateBoard, candidateTodos } from "#/capabilities/pool/candidates";
import { followUps } from "#/capabilities/pool/follow-ups";
import {
	assigneesFor,
	ownerCandidatesFor,
} from "#/capabilities/pool/person-owners";
import {
	decideImport,
	reviewImport,
	uploadResume,
} from "#/capabilities/pool/talent-import";
import {
	candidateFilters,
	ownerMutation,
	touchTakeover,
} from "#/kernel/candidates";
import { followUpFilters } from "#/kernel/follow-ups";
import { optionalTouchSchema, touchSchema } from "#/kernel/touch";
import { profileRangeOf } from "#/kernel/visibility";
import { wakeIngestionJob } from "#/platform/jobs/queue";
import { requireAbility } from "./auth-functions";

export const loadCandidateTodos = createServerFn({ method: "GET" })
	.middleware([requireAbility("pool:operate")])
	.validator(z.object({ today: z.iso.date().optional() }).optional())
	.handler(({ context, data }) =>
		candidateTodos(context.viewer.id, data?.today),
	);
export const loadFollowUps = createServerFn({ method: "GET" })
	.middleware([requireAbility("pool:operate")])
	.validator(
		followUpFilters.extend({
			today: z.iso.date().optional(),
			page: z.int().positive(),
			q: z.string().optional(),
		}),
	)
	.handler(({ context, data }) => followUps(context.viewer.id, data));
export const loadCandidateBoard = createServerFn({ method: "GET" })
	.middleware([requireAbility("pool:read")])
	.validator(
		candidateFilters.extend({
			today: z.iso.date().optional(),
			page: z.int().positive(),
			q: z.string().optional(),
			tab: z.enum(["members", "imports"]),
		}),
	)
	.handler(({ context, data }) => candidateBoard(context.viewer.id, data));
export const reviewResume = createServerFn({ method: "GET" })
	.middleware([requireAbility("pool:operate")])
	.validator(z.string())
	.handler(({ context, data }) => reviewImport(context.viewer.id, data));
export const draftTouch = createServerFn({ method: "POST" })
	.middleware([requireAbility("pool:operate")])
	.validator(touchDraftRequest)
	.handler(({ data, context }) => assistTouch(context.viewer.id, data));
export const recordTouch = createServerFn({ method: "POST" })
	.middleware([requireAbility("pool:operate")])
	.validator(
		z.object({
			person: z.string(),
			touch: touchSchema,
			takeover: touchTakeover.optional(),
		}),
	)
	.handler(({ context, data }) =>
		runCommand(context.viewer, "ui", {
			kind: "record_touch",
			personId: data.person,
			touch: data.touch,
			takeover: data.takeover,
		}),
	);
export const reviseTouch = createServerFn({ method: "POST" })
	.middleware([requireAbility("pool:operate")])
	.validator(
		z.object({
			id: z.int().positive(),
			touch: touchSchema.nullable(),
		}),
	)
	.handler(({ context, data }) =>
		data.touch
			? runCommand(context.viewer, "ui", {
					kind: "revise_touch",
					touchId: data.id,
					touch: data.touch,
				})
			: runCommand(context.viewer, "ui", {
					kind: "delete_touch",
					touchId: data.id,
				}),
	);
export const deleteSource = createServerFn({ method: "POST" })
	.middleware([requireAbility("pool:operate")])
	.validator(z.object({ source: z.string().min(1).max(64) }))
	.handler(({ context, data }) =>
		runCommand(context.viewer, "ui", {
			kind: "delete_source",
			sourceId: data.source,
		}),
	);
export const submitDecision = createServerFn({ method: "POST" })
	.middleware([requireAbility("pool:operate")])
	.validator(
		z.object({
			id: z.string(),
			choice: z.union([z.literal("retry"), decisionSchema]),
		}),
	)
	.handler(async ({ context, data }) => {
		const added = await decideImport(context.viewer.id, data.id, data.choice);
		if (added) await wakeIngestionJob("derive");
		if (data.choice === "retry" || data.choice.action === "cancel")
			await wakeIngestionJob("resume-import");
	});
export const addResume = createServerFn({ method: "POST" })
	.middleware([requireAbility("pool:operate")])
	.validator((input: FormData) => {
		if (!(input instanceof FormData)) throw new Error("请选择 PDF 文件");
		const file = input.get("file");
		if (!(file instanceof File) || file.size > 20 * 1024 * 1024)
			throw new Error("请选择 20 MB 以内的 PDF 文件");
		const range = profileRangeOf(
			input.get("visibility") ?? undefined,
			input.get("orgPath") ?? undefined,
		);
		const touch = optionalTouchSchema.parse({
			intent: input.get("intent") || null,
			nextFollowUp: input.get("nextFollowUp") || null,
			touched: input.get("touched") || null,
			notes: input.get("notes") ?? "",
		});
		return { file, range, touch };
	})
	.handler(async ({ context, data }) => {
		const id = await uploadResume(
			context.viewer.id,
			data.range,
			data.file.name,
			new Uint8Array(await data.file.arrayBuffer()),
			data.touch,
		);
		await wakeIngestionJob("resume-import");
		return id;
	});

export const setPersonOwner = createServerFn({ method: "POST" })
	.middleware([requireAbility("pool:operate")])
	.validator(ownerMutation)
	.handler(({ context, data }) =>
		runCommand(context.viewer, "ui", { kind: "set_owner", mutation: data }),
	);

export const loadOwnerCandidates = createServerFn({ method: "GET" })
	.middleware([requireAbility("pool:operate")])
	.validator(z.object({ personId: z.string().min(1).max(64) }))
	.handler(({ context, data }) =>
		ownerCandidatesFor(context.viewer.id, data.personId),
	);

export const loadAssignees = createServerFn({ method: "GET" })
	.middleware([requireAbility("pool:operate")])
	.handler(({ context }) => assigneesFor(context.viewer.id));
