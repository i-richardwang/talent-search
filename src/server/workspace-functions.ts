import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { runCopilotTurn } from "#/agents/workspace/copilot";
import { commitCommands, planCommands } from "#/capabilities/executor";
import { tokenRequest } from "#/lib/auth";
import { copilotTurnInput, workspaceOps } from "#/lib/workspace-ops";
import { createApiToken, listApiTokens, revokeApiToken } from "./api-tokens";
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

export const runWorkspaceCopilot = createServerFn({ method: "POST" })
	.middleware([requireAbility("copilot:use")])
	.validator(copilotTurnInput)
	.handler(({ context, data }) => runCopilotTurn(context.viewer, data));
