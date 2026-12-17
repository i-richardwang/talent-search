import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { isCopilotRunActive, stopCopilotRun } from "#/agents/workspace/runs";
import { commitCommands, planCommands } from "#/capabilities/executor";
import * as sessions from "#/capabilities/workspace/sessions";
import { tokenRequest } from "#/kernel/auth";
import { copilotSessionId, workspaceOps } from "#/kernel/workspace-ops";
import {
	createApiToken,
	listApiTokens,
	revokeApiToken,
} from "#/platform/auth/api-tokens";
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

export const commitWorkspaceOps = createServerFn({ method: "POST" })
	.middleware([operating])
	.validator(batch)
	.handler(({ context, data }) =>
		commitCommands(context.viewer, "ui", data.operations),
	);

const copilot = requireAbility("copilot:use");
const sessionInput = z.object({ sessionId: copilotSessionId });
export const listCopilotSessions = createServerFn({ method: "GET" })
	.middleware([copilot])
	.handler(({ context }) =>
		sessions.listCopilotSessions(context.viewer, isCopilotRunActive),
	);
export const loadCopilotSession = createServerFn({ method: "GET" })
	.middleware([copilot])
	.validator(sessionInput)
	.handler(({ context, data }) =>
		sessions.loadCopilotSession(
			context.viewer,
			data.sessionId,
			isCopilotRunActive,
		),
	);
export const deleteCopilotSession = createServerFn({ method: "POST" })
	.middleware([copilot])
	.validator(sessionInput)
	.handler(async ({ context, data }) => {
		await stopCopilotRun(context.viewer, data.sessionId);
		return sessions.deleteCopilotSession(context.viewer, data.sessionId);
	});
export const recordCopilotCommit = createServerFn({ method: "POST" })
	.middleware([copilot, operating])
	.validator(
		sessionInput.extend({
			messageId: z.int().positive(),
			operations: workspaceOps,
		}),
	)
	.handler(
		async ({
			context: { viewer },
			data: { sessionId, messageId, operations },
		}) => {
			await sessions.claimCopilotProposal(
				viewer,
				sessionId,
				messageId,
				operations,
			);
			const { receipts, ...committed } = await commitCommands(
				viewer,
				"ui",
				operations,
			);
			await sessions.recordCopilotProposalCommit(viewer, sessionId, messageId, {
				committedOps: operations,
				committed,
				receipts,
			});
			return { ...committed, receipts };
		},
	);
