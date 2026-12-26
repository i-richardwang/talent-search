import { createMiddleware, createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import { accountOrgs, changeOwnPassword } from "#/capabilities/admin/accounts";
import {
	assistantsFor,
	currentDeployment,
} from "#/capabilities/admin/assembly";
import { publicError } from "#/capabilities/errors";
import type { Ability } from "#/kernel/auth";
import { DomainError } from "#/kernel/errors";
import type { DeploymentConfig } from "#/kernel/modules";
import { deniedReason, requireViewer, viewer } from "#/platform/auth/access";

/**
 * 每个 RPC 的最外层：业务拒绝与参数错误原样交给页面，数据库与运行时异常只留通用说明，
 * 表名、语句与约束名不出服务端。Response 与跳转不是 Error，原样放行。
 */
const sanitized = createMiddleware({ type: "function" }).server(
	async ({ next }) => {
		try {
			return await next();
		} catch (error) {
			throw error instanceof Error ? publicError(error) : error;
		}
	},
);

/** 登录前也要用（登录页、404），只下发形态、模块与实例名。 */
export const loadDeployment = createServerFn({ method: "GET" })
	.middleware([sanitized])
	.handler((): DeploymentConfig => currentDeployment());

export const currentUser = createServerFn({ method: "GET" })
	.middleware([sanitized])
	.handler(async () => {
		const user = await viewer(getRequestHeaders());
		return (
			user && {
				id: user.id,
				name: user.name,
				username: user.username,
				admin: user.admin,
				abilities: user.abilities,
				...assistantsFor(user.abilities),
				orgs: await accountOrgs(user.id),
			}
		);
	});

export const authenticated = createMiddleware({ type: "function" })
	.middleware([sanitized])
	.server(async ({ next }) =>
		next({ context: { viewer: await requireViewer(getRequestHeaders()) } }),
	);

type AnyOf = [Ability, ...Ability[]];

/**
 * 每组能力具备其一即可，给了几组就要每组都满足；不管几组都只取一次会话。
 * 例：requireAbility(["copilot:use"], ["list:write", "pool:operate"])。
 */
export function requireAbility(...required: AnyOf | [AnyOf, ...AnyOf[]]) {
	const groups = (
		Array.isArray(required[0]) ? required : [required]
	) as AnyOf[];
	return createMiddleware({ type: "function" })
		.middleware([sanitized])
		.server(async ({ next }) => {
			const [first = [], ...rest] = groups;
			const user = await requireViewer(getRequestHeaders(), ...first);
			for (const anyOf of rest)
				if (!anyOf.some((ability) => user.abilities[ability]))
					throw new Response(
						[...new Set(anyOf.map((a) => deniedReason(a)))].join("，或"),
						{ status: 403 },
					);
			return next({ context: { viewer: user } });
		});
}

export const changePassword = createServerFn({ method: "POST" })
	.middleware([authenticated])
	.validator((d: { current: unknown; next: unknown }) => {
		if (typeof d.current !== "string" || typeof d.next !== "string")
			throw new DomainError("密码格式无效");
		return { current: d.current, next: d.next };
	})
	.handler(({ data }) =>
		changeOwnPassword(getRequestHeaders(), data.current, data.next),
	);
