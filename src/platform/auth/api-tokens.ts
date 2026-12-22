import "@tanstack/react-start/server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { UI_ORIGIN } from "#/kernel/audit";
import type { TokenScope, TokenStatus, TokenSummary } from "#/kernel/auth";
import {
	abilitiesOf,
	canWriteWorkspace,
	deploymentAbilitiesOf,
	poolAccessOf,
	TOKEN_ACTIVE_MAX,
	TOKEN_SCOPE_LABEL,
	type TokenRequest,
	tokenRequest,
} from "#/kernel/auth";
import { DomainError } from "#/kernel/errors";
import { recordAccount } from "#/platform/audit/audit";
import { db } from "#/platform/db";
import { apiToken, authUser } from "#/platform/db/schema";
import {
	assertModuleEnabled,
	enabledModules,
} from "#/platform/runtime/deployment";
import { type Actor, actorOf } from "./access";

const TOKEN_MARK = "ts_";
const PREFIX_LENGTH = 11;
/** 32 字节随机数的 base64url 编码长度。 */
const SECRET_LENGTH = 43;
const TOKEN_SHAPE = new RegExp(
	`^${TOKEN_MARK}[A-Za-z0-9_-]{${SECRET_LENGTH}}$`,
);
const TOUCH_INTERVAL = "5 minutes";

const digest = (raw: string) => createHash("sha256").update(raw).digest("hex");

const ACTIVE = sql`${apiToken.revokedAt} is null and (${apiToken.expiresAt} is null or ${apiToken.expiresAt} > now())`;

const SUMMARY = {
	id: apiToken.id,
	name: apiToken.name,
	prefix: apiToken.prefix,
	scope: apiToken.scope,
	status: sql<TokenStatus>`case when ${apiToken.revokedAt} is not null then 'revoked'
		when ${apiToken.expiresAt} is not null and ${apiToken.expiresAt} <= now() then 'expired'
		else 'active' end`,
	expiresAt: sql<
		string | null
	>`to_char(${apiToken.expiresAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`,
	lastUsedAt: sql<
		string | null
	>`to_char(${apiToken.lastUsedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`,
	createdAt: sql<string>`to_char(${apiToken.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`,
};

/** 审计里指明是哪个令牌：只有可以公开的前缀与档位，不含令牌本身。 */
const tokenNote = (prefix: string, scope: TokenScope) =>
	`${prefix}（${TOKEN_SCOPE_LABEL[scope]}）`;

/** 锁住账号行串行化同一账号的签发，活跃令牌数上限才不会被并发绕过。 */
export async function createApiToken(userId: string, input: TokenRequest) {
	assertModuleEnabled("mcp");
	const { name, scope, expiresInDays } = tokenRequest.parse(input);
	const modules = enabledModules();
	if (scope === "operate" && !canWriteWorkspace(deploymentAbilitiesOf(modules)))
		throw new DomainError(
			"当前版本没有可维护的寻访清单或外部人才库，只能签发查看令牌",
		);
	const token = `${TOKEN_MARK}${randomBytes(32).toString("base64url")}`;
	return db.transaction(async (tx) => {
		const [owner] = await tx
			.select({
				id: authUser.id,
				role: authUser.role,
				poolAccess: authUser.externalPoolAccess,
			})
			.from(authUser)
			.where(and(eq(authUser.id, userId), sql`${authUser.banned} is not true`))
			.for("update");
		if (!owner) throw new DomainError("账号不可用");
		if (
			scope === "operate" &&
			!canWriteWorkspace(
				abilitiesOf(
					{ role: owner.role, poolAccess: poolAccessOf(owner.poolAccess) },
					modules,
				),
			)
		)
			throw new DomainError("当前账号没有可维护的权限，只能签发查看令牌");
		const [{ active } = { active: 0 }] = await tx
			.select({ active: sql<number>`count(*)::int` })
			.from(apiToken)
			.where(and(eq(apiToken.userId, userId), ACTIVE));
		if (active >= TOKEN_ACTIVE_MAX)
			throw new DomainError(
				`最多同时保留 ${TOKEN_ACTIVE_MAX} 个有效令牌，请先撤销不用的`,
			);
		const id = randomUUID();
		await tx.insert(apiToken).values({
			id,
			userId,
			name,
			prefix: token.slice(0, PREFIX_LENGTH),
			tokenHash: digest(token),
			scope,
			expiresAt:
				expiresInDays === null
					? null
					: sql`now() + make_interval(days => ${expiresInDays})`,
		});
		await recordAccount(tx, {
			userId,
			origin: UI_ORIGIN,
			action: "create-token",
			accountId: userId,
			text: tokenNote(token.slice(0, PREFIX_LENGTH), scope),
		});
		const [summary] = await tx
			.select(SUMMARY)
			.from(apiToken)
			.where(eq(apiToken.id, id));
		if (!summary) throw new Error("令牌没有生成成功");
		return { token, summary };
	});
}

export async function listApiTokens(userId: string): Promise<TokenSummary[]> {
	assertModuleEnabled("mcp");
	return db
		.select(SUMMARY)
		.from(apiToken)
		.where(eq(apiToken.userId, userId))
		.orderBy(desc(apiToken.createdAt), desc(apiToken.id));
}

/** 只能撤销本人的令牌；已撤销的再撤销视为成功且不重复记审计。 */
export async function revokeApiToken(userId: string, tokenId: string) {
	assertModuleEnabled("mcp");
	await db.transaction(async (tx) => {
		const [token] = await tx
			.select({
				revokedAt: apiToken.revokedAt,
				prefix: apiToken.prefix,
				scope: apiToken.scope,
			})
			.from(apiToken)
			.where(and(eq(apiToken.id, tokenId), eq(apiToken.userId, userId)))
			.for("update");
		if (!token) throw new DomainError("找不到这个令牌");
		if (token.revokedAt) return;
		await tx
			.update(apiToken)
			.set({ revokedAt: sql`now()` })
			.where(eq(apiToken.id, tokenId));
		await recordAccount(tx, {
			userId,
			origin: UI_ORIGIN,
			action: "revoke-token",
			accountId: userId,
			text: tokenNote(token.prefix, token.scope),
		});
	});
}

/** 每次请求实时核对吊销、过期与账号停用，不做缓存。 */
export async function authenticateApiToken(raw: string): Promise<Actor | null> {
	assertModuleEnabled("mcp");
	if (!TOKEN_SHAPE.test(raw)) return null;
	const [found] = await db
		.select({
			tokenId: apiToken.id,
			prefix: apiToken.prefix,
			scope: apiToken.scope,
			id: authUser.id,
			name: authUser.name,
			username: authUser.username,
			role: authUser.role,
			poolAccess: authUser.externalPoolAccess,
		})
		.from(apiToken)
		.innerJoin(authUser, eq(authUser.id, apiToken.userId))
		.where(
			and(
				eq(apiToken.tokenHash, digest(raw)),
				ACTIVE,
				sql`${authUser.banned} is not true`,
			),
		);
	if (!found) return null;
	// 最近使用时间只用于展示，节流写入避免每个请求都改同一行。
	await db
		.update(apiToken)
		.set({ lastUsedAt: sql`now()` })
		.where(
			and(
				eq(apiToken.id, found.tokenId),
				sql`(${apiToken.lastUsedAt} is null or ${apiToken.lastUsedAt} < now() - ${TOUCH_INTERVAL}::interval)`,
			),
		);
	return actorOf(
		{
			id: found.id,
			name: found.name,
			username: found.username,
			role: found.role,
			poolAccess: poolAccessOf(found.poolAccess),
		},
		{
			kind: "token",
			tokenId: found.tokenId,
			prefix: found.prefix,
			scope: found.scope,
		},
	);
}
