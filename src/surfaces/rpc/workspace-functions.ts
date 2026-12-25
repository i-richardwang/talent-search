import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { stopCopilotRun } from "#/agents/workspace/runs";
import { planCommands } from "#/capabilities/executor";
import { lookupCandidates } from "#/capabilities/people/queries";
import {
	createApiToken,
	listApiTokens,
	revokeApiToken,
} from "#/capabilities/workspace/api-tokens";
import {
	commitCopilotProposal,
	editCopilotDraft,
} from "#/capabilities/workspace/commit";
import * as sessions from "#/capabilities/workspace/sessions";
import { tokenRequest } from "#/kernel/auth";

import {
	copilotBatch,
	copilotDraftChange,
	copilotSessionId,
	planDigest,
	workspaceOps,
} from "#/kernel/workspace-ops";
import { requireAbility } from "./auth-functions";

const batch = z.object({ operations: workspaceOps });
const operating = requireAbility("list:write", "pool:operate");

export const loadApiTokens = createServerFn({ method: "GET" })
	.middleware([requireAbility("token:manage")])
	.handler(({ context }) => listApiTokens(context.viewer.id));

export const issueApiToken = createServerFn({ method: "POST" })
	.middleware([requireAbility("token:manage")])
	.validator(tokenRequest)
	.handler(({ context, data }) => createApiToken(context.viewer.id, data));

export const removeApiToken = createServerFn({ method: "POST" })
	.middleware([requireAbility("token:manage")])
	.validator(z.object({ id: z.uuid() }))
	.handler(({ context, data }) => revokeApiToken(context.viewer.id, data.id));

export const previewWorkspaceOps = createServerFn({ method: "POST" })
	.middleware([operating])
	.validator(batch)
	.handler(({ context, data }) =>
		planCommands(context.viewer, "ui", data.operations),
	);

const copilot = requireAbility("copilot:use");
export const findCopilotCandidates = createServerFn({ method: "POST" })
	.middleware([requireAbility(["copilot:use"], ["list:write", "pool:operate"])])
	.validator(z.object({ q: z.string().trim().min(1).max(64) }))
	.handler(({ context, data }) => lookupCandidates(context.viewer, data.q));

const sessionInput = z.object({ sessionId: copilotSessionId });
export const loadCopilotSession = createServerFn({ method: "GET" })
	.middleware([copilot])
	.validator(sessionInput)
	.handler(({ context, data }) =>
		sessions.loadCopilotSession(context.viewer, data.sessionId),
	);
export const deleteCopilotSession = createServerFn({ method: "POST" })
	.middleware([copilot])
	.validator(sessionInput)
	.handler(async ({ context, data }) => {
		await stopCopilotRun(context.viewer, data.sessionId);
		return sessions.deleteCopilotSession(context.viewer, data.sessionId);
	});
export const editCopilotProposal = createServerFn({ method: "POST" })
	.middleware([requireAbility(["copilot:use"], ["list:write", "pool:operate"])])
	.validator(
		sessionInput.extend({
			messageId: z.int().positive(),
			revision: z.int().nonnegative(),
			change: copilotDraftChange,
		}),
	)
	.handler(({ context, data }) => editCopilotDraft(context.viewer, data));

export const recordCopilotCommit = createServerFn({ method: "POST" })
	.middleware([requireAbility(["copilot:use"], ["list:write", "pool:operate"])])
	.validator(
		sessionInput.extend({
			messageId: z.int().positive(),
			revision: z.int().nonnegative(),
			batch: copilotBatch,
			operations: workspaceOps,
			digest: planDigest,
		}),
	)
	.handler(({ context, data }) => commitCopilotProposal(context.viewer, data));
