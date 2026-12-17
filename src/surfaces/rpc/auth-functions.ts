import { createMiddleware, createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import {
	accountOrgs,
	changeOwnPassword,
	createUser,
	listAccounts,
	organizations,
	resetUserPassword,
	setUserDisabled,
	setUserRole,
	setUserScope,
} from "#/capabilities/admin/accounts";
import { type Ability, poolAccessOf } from "#/kernel/auth";
import type { DeploymentConfig } from "#/kernel/modules";
import { tableQuery } from "#/kernel/paging";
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

export const accountTable = createServerFn({ method: "GET" })
	.middleware([requireAbility("account:manage")])
	.validator(tableQuery)
	.handler(({ data }) => listAccounts(data.q, data.page));

const username = (d: { username: unknown }) => String(d.username ?? "");

const ORGS_MAX = 50;

function orgsIn(raw: unknown): string[] {
	if (
		!Array.isArray(raw) ||
		!raw.every((org): org is string => typeof org === "string")
	)
		throw new Error("数据范围应是几条部门路径");
	if (raw.length > ORGS_MAX) throw new Error(`数据范围最多 ${ORGS_MAX} 个组织`);
	return raw;
}

export const createAccount = createServerFn({ method: "POST" })
	.middleware([requireAbility("account:manage")])
	.validator(
		(d: {
			username: unknown;
			name: unknown;
			admin: unknown;
			poolAccess: unknown;
			orgs: unknown;
		}) => ({
			username: username(d),
			name: String(d.name ?? ""),
			admin: d.admin === true,
			poolAccess: poolAccessOf(d.poolAccess),
			orgs: orgsIn(d.orgs),
		}),
	)
	.handler(({ data, context }) =>
		createUser(
			context.viewer.id,
			data.username,
			data.name,
			data.admin,
			data.orgs,
			data.poolAccess,
		),
	);

export const setAccountScope = createServerFn({ method: "POST" })
	.middleware([requireAbility("account:manage")])
	.validator(
		(d: { username: unknown; orgs: unknown; poolAccess: unknown }) => ({
			username: username(d),
			poolAccess: poolAccessOf(d.poolAccess),
			orgs: orgsIn(d.orgs),
		}),
	)
	.handler(({ data, context }) =>
		setUserScope(context.viewer.id, data.username, data.orgs, data.poolAccess),
	);

export const organizationTree = createServerFn({ method: "GET" })
	.middleware([requireAbility("account:manage")])
	.handler(() => organizations());

export const resetPassword = createServerFn({ method: "POST" })
	.middleware([requireAbility("account:manage")])
	.validator((d: { username: unknown }) => ({ username: username(d) }))
	.handler(({ data, context }) =>
		resetUserPassword(context.viewer.id, data.username),
	);

export const setAccountRole = createServerFn({ method: "POST" })
	.middleware([requireAbility("account:manage")])
	.validator((d: { username: unknown; admin: unknown }) => ({
		username: username(d),
		admin: d.admin === true,
	}))
	.handler(({ data, context }) =>
		setUserRole(context.viewer.id, data.username, data.admin),
	);

export const setAccountDisabled = createServerFn({ method: "POST" })
	.middleware([requireAbility("account:manage")])
	.validator((d: { username: unknown; disabled: unknown }) => ({
		username: username(d),
		disabled: d.disabled === true,
	}))
	.handler(({ data, context }) =>
		setUserDisabled(context.viewer.id, data.username, data.disabled),
	);
