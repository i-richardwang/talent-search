import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { decisionSchema } from "#/ingestion/decision";
import { optionalTouchSchema, touchSchema } from "#/ingestion/touch";
import { followUpFilters } from "#/lib/follow-ups";
import { ownerMutation, poolFilters, touchTakeover } from "#/lib/talent-pool";
import {
	changePersonOwner,
	ownerCandidatesFor,
	poolAssigneesFor,
} from "#/server/person-owners";
import { addTouch, changeTouch } from "#/server/person-touches";
import { organizations } from "./accounts";
import { requireAbility } from "./auth-functions";
import { followUps } from "./follow-ups";
import { wakeIngestionJob } from "./jobs";
import { decideImport, reviewImport, uploadResume } from "./talent-import";
import {
	joinPool,
	listPoolOptions,
	poolBoard,
	poolTodos,
	removeMember,
	setTalentPool,
} from "./talent-pools";
import { assistInput, assistTouch } from "./touch-assist";

export const loadPoolTodos = createServerFn({ method: "GET" })
	.middleware([requireAbility("pool:operate")])
	.validator(z.object({ today: z.iso.date().optional() }).optional())
	.handler(({ context, data }) => poolTodos(context.viewer.id, data?.today));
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
export const poolOptions = createServerFn({ method: "GET" })
	.middleware([requireAbility("pool:read")])
	.handler(({ context }) => listPoolOptions(context.viewer.id));
export const addMember = createServerFn({ method: "POST" })
	.middleware([requireAbility("pool:operate")])
	.validator(
		z.object({
			people: z.array(z.string().min(1)).min(1),
			pool: z.string().min(1),
		}),
	)
	.handler(({ context, data }) =>
		joinPool(context.viewer.id, data.pool, data.people),
	);
export const loadPoolBoard = createServerFn({ method: "GET" })
	.middleware([requireAbility("pool:read")])
	.validator(
		poolFilters.extend({
			today: z.iso.date().optional(),
			page: z.int().positive(),
			pool: z.string().optional(),
			q: z.string().optional(),
			tab: z.enum(["members", "imports"]),
		}),
	)
	.handler(({ context, data }) => poolBoard(context.viewer.id, data));
export const reviewResume = createServerFn({ method: "GET" })
	.middleware([requireAbility("pool:operate")])
	.validator(z.string())
	.handler(({ context, data }) => reviewImport(context.viewer.id, data));
export const changePool = createServerFn({ method: "POST" })
	.middleware([requireAbility("pool:manage")])
	.validator(
		z.object({
			id: z.string().optional(),
			name: z.string().trim().min(1).max(100),
			org: z.string().max(500).nullable(),
		}),
	)
	.handler(({ context, data }) => setTalentPool(context.viewer.id, data));
export const draftTouch = createServerFn({ method: "POST" })
	.middleware([requireAbility("pool:operate")])
	.validator(assistInput)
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
		addTouch(context.viewer.id, data.person, data.touch, data.takeover),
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
		changeTouch(context.viewer.id, data.id, data.touch),
	);
export const dropMember = createServerFn({ method: "POST" })
	.middleware([requireAbility("pool:operate")])
	.validator(z.object({ pool: z.string(), person: z.string() }))
	.handler(async ({ context, data }) => {
		await removeMember(context.viewer.id, data.pool, data.person);
		await wakeIngestionJob("resume-import");
	});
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
		const file = input.get("file"),
			pool = input.get("pool");
		if (
			!(file instanceof File) ||
			typeof pool !== "string" ||
			file.size > 20 * 1024 * 1024
		)
			throw new Error("请选择 20 MB 以内的 PDF 文件");
		const touch = optionalTouchSchema.parse({
			intent: input.get("intent") || null,
			nextFollowUp: input.get("nextFollowUp") || null,
			touched: input.get("touched") || null,
			notes: input.get("notes") ?? "",
		});
		return { file, pool, touch };
	})
	.handler(async ({ context, data }) => {
		const id = await uploadResume(
			context.viewer.id,
			data.pool,
			data.file.name,
			new Uint8Array(await data.file.arrayBuffer()),
			data.touch,
		);
		await wakeIngestionJob("resume-import");
		return id;
	});

export const poolOrganizations = createServerFn({ method: "GET" })
	.middleware([requireAbility("pool:manage")])
	.handler(({ context }) => organizations(context.viewer.id));

export const setPersonOwner = createServerFn({ method: "POST" })
	.middleware([requireAbility("pool:operate")])
	.validator(ownerMutation)
	.handler(({ context, data }) => changePersonOwner(context.viewer.id, data));

export const loadOwnerCandidates = createServerFn({ method: "GET" })
	.middleware([requireAbility("pool:operate")])
	.validator(z.object({ personId: z.string().min(1).max(64) }))
	.handler(({ context, data }) =>
		ownerCandidatesFor(context.viewer.id, data.personId),
	);

export const loadPoolAssignees = createServerFn({ method: "GET" })
	.middleware([requireAbility("pool:operate")])
	.validator(z.object({ poolId: z.string().min(1).max(64).nullable() }))
	.handler(({ context, data }) =>
		poolAssigneesFor(context.viewer.id, data.poolId),
	);
