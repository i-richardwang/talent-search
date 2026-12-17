import { createMiddleware, createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import { accountOrgs, changeOwnPassword } from "#/capabilities/admin/accounts";
import type { Ability } from "#/kernel/auth";
import type { DeploymentConfig } from "#/kernel/modules";
import { profileConfigured } from "#/platform/ai/router";
import { requireViewer, viewer } from "#/platform/auth/access";
import { deployment } from "#/platform/runtime/deployment";

/** 登录前也要用（登录页、404），只下发形态、模块与实例名。 */
export const loadDeployment = createServerFn({ method: "GET" }).handler(
	(): DeploymentConfig => deployment(),
);

export const currentUser = createServerFn({ method: "GET" }).handler(
	async () => {
		const user = await viewer(getRequestHeaders());
		return (
			user && {
				id: user.id,
				name: user.name,
				username: user.username,
				admin: user.admin,
				abilities: user.abilities,
				touchAssist:
					user.abilities["pool:operate"] && profileConfigured("touch"),
				copilot: user.abilities["copilot:use"] && profileConfigured("copilot"),
				orgs: await accountOrgs(user.id),
			}
		);
	},
);

export const authenticated = createMiddleware({ type: "function" }).server(
	async ({ next }) =>
		next({ context: { viewer: await requireViewer(getRequestHeaders()) } }),
);

/** 传入多项能力时具备其一即可。 */
export function requireAbility(...anyOf: [Ability, ...Ability[]]) {
	return createMiddleware({ type: "function" }).server(async ({ next }) =>
		next({
			context: {
				viewer: await requireViewer(getRequestHeaders(), ...anyOf),
			},
		}),
	);
}

export const changePassword = createServerFn({ method: "POST" })
	.middleware([authenticated])
	.validator((d: { current: unknown; next: unknown }) => {
		if (typeof d.current !== "string" || typeof d.next !== "string")
			throw new Error("密码格式无效");
		return { current: d.current, next: d.next };
	})
	.handler(({ data }) =>
		changeOwnPassword(getRequestHeaders(), data.current, data.next),
	);
