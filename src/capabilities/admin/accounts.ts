import "@tanstack/react-start/server-only";
import { randomInt, randomUUID } from "node:crypto";
import { APIError } from "better-auth/api";
import { hashPassword } from "better-auth/crypto";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import type { AccountAction } from "#/kernel/audit";
import { SYSTEM_ORIGIN, UI_ORIGIN } from "#/kernel/audit";
import type { AccountRow, PasswordRefusal } from "#/kernel/auth";
import {
	abilitiesOf,
	effectivePoolAccess,
	isAdmin,
	NAME_MAX,
	PASSWORD_MAX,
	PASSWORD_MIN,
	type PoolAccess,
	poolAccessOf,
	usernameOf,
} from "#/kernel/auth";
import { DomainError } from "#/kernel/errors";
import { type OrgNode, orgsOf, orgTree, within } from "#/kernel/org";
import { pageAt, type TablePage, tablePage } from "#/kernel/paging";
import { escapeLike } from "#/kernel/sql";
import { recordAccount } from "#/platform/audit/audit";
import { getAuth } from "#/platform/auth/auth";
import { db } from "#/platform/db";
import { rangeVisibleTo } from "#/platform/db/access";
import {
	accountScope,
	apiToken,
	authAccount,
	authSession,
	authUser,
	personOwner,
} from "#/platform/db/schema";
import { withReadSnapshot } from "#/platform/db/snapshot";
import { enabledModules, moduleEnabled } from "#/platform/runtime/deployment";

type AccountChange =
	| {
			action: "create";
			username: string;
			password: string;
			orgs: string[];
			name?: string;
			role?: string;
			poolAccess?: string;
	  }
	| { action: "set-scope"; username: string; orgs: string[] }
	| { action: "reset-password"; username: string; password: string }
	| { action: "set-pool-access"; username: string; poolAccess: string }
	| { action: "set-role"; username: string; role: string }
	| { action: "disable" | "enable"; username: string };

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function checkedUsername(raw: string): string {
	const username = usernameOf(raw);
	if (!username)
		throw new DomainError("用户名须为 3–30 个英文字母、数字、下划线或点");
	return username;
}

type Role = "user" | "admin";

function roleOf(raw: string): Role {
	if (raw !== "user" && raw !== "admin")
		throw new DomainError("角色只能是 user 或 admin");
	return raw;
}

const roleFor = (admin: boolean): Role => (admin ? "admin" : "user");

const validLength = (password: string) =>
	password.length >= PASSWORD_MIN && password.length <= PASSWORD_MAX;

/** 密码哈希耗时较长，应在获取行锁前计算。 */
async function hashed(password: string) {
	if (!validLength(password))
		throw new DomainError(`密码须为 ${PASSWORD_MIN}–${PASSWORD_MAX} 个字符`);
	return hashPassword(password);
}

/** 剔除易混淆字符（0/O、1/l/I），便于人工抄录或口头传达初始密码。 */
const ALPHABET = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";

function generatedPassword() {
	return Array.from(
		{ length: 16 },
		() => ALPHABET[randomInt(ALPHABET.length)],
	).join("");
}

type NewAccount = {
	username: string;
	name: string;
	role: Role;
	poolAccess: PoolAccess;
	password: string;
	orgs: string[];
};

function checkedOrgs(raws: readonly string[]): string[] {
	const orgs = orgsOf(raws);
	if (!orgs) throw new DomainError("数据范围至少要有一个组织");
	return orgs;
}

/** CLI 入口不走此校验，以便首次同步前创建初始管理员。 */
async function onTree(orgs: readonly string[]) {
	const tree = new Set((await organizations()).map((node) => node.path));
	const unknown = orgs.filter((org) => !tree.has(org));
	if (unknown.length > 0)
		throw new DomainError(`组织树上没有：${unknown.join("、")}`);
}

async function setScope(tx: Tx, userId: string, orgs: readonly string[]) {
	await tx.delete(accountScope).where(eq(accountScope.userId, userId));
	await tx
		.insert(accountScope)
		.values(orgs.map((orgPath) => ({ userId, orgPath })));
	// 组织范围缩窄后，释放已无任何可见外部资料的候选人归属，避免留下幽灵跟进人。
	await tx.execute(
		sql`delete from person_owner o where o.owner_id = ${userId}
			and not exists (
				select from profile_source ext
				where ext.person_id = o.person_id and ext.source_kind <> 'hris'
				and ${sql.raw(rangeVisibleTo("o.owner_id", "ext.visibility", "ext.org_path"))}
			)`,
	);
}

/** 账号不能再维护外部人才库时，名下的候选人一并释放，别人才能直接接手。 */
const releaseOwnership = (tx: Tx, userId: string) =>
	tx.delete(personOwner).where(eq(personOwner.ownerId, userId));

async function setPoolAccess(
	tx: Tx,
	id: string,
	role: string | null,
	access: PoolAccess,
) {
	const effective = effectivePoolAccess(role, access);
	await tx
		.update(authUser)
		.set({ externalPoolAccess: effective })
		.where(eq(authUser.id, id));
	if (effective !== "operate") await releaseOwnership(tx, id);
}

async function insertAccount(tx: Tx, account: NewAccount) {
	const name = account.name.trim() || account.username;
	if (name.length > NAME_MAX)
		throw new DomainError(`显示名称不能超过 ${NAME_MAX} 个字符`);
	const id = randomUUID();
	const [created] = await tx
		.insert(authUser)
		.values({
			id,
			// Better Auth 要求 email 字段非空，使用 RFC 2606 保留的不可投递占位地址
			email: `${id}@users.invalid`,
			name,
			role: account.role,
			externalPoolAccess: effectivePoolAccess(account.role, account.poolAccess),
			username: account.username,
		})
		.onConflictDoNothing({ target: authUser.username })
		.returning({ id: authUser.id });
	if (!created) return null;
	await tx.insert(authAccount).values({
		id: randomUUID(),
		accountId: id,
		providerId: "credential",
		userId: id,
		password: account.password,
	});
	await setScope(tx, id, account.orgs);
	return id;
}

const signOutEverywhere = (tx: Tx, userId: string) =>
	tx.delete(authSession).where(eq(authSession.userId, userId));

async function setPassword(tx: Tx, userId: string, password: string) {
	const changed = await tx
		.update(authAccount)
		.set({ password })
		.where(
			and(
				eq(authAccount.userId, userId),
				eq(authAccount.providerId, "credential"),
			),
		)
		.returning({ id: authAccount.id });
	if (!changed.length) throw new DomainError("账号没有密码凭据，未作修改");
	await signOutEverywhere(tx, userId);
}

async function setRole(tx: Tx, userId: string, role: Role) {
	await tx
		.update(authUser)
		.set({ role, externalPoolAccess: isAdmin(role) ? "operate" : undefined })
		.where(eq(authUser.id, userId));
}

async function setDisabled(tx: Tx, userId: string, disabled: boolean) {
	await tx
		.update(authUser)
		.set({ banned: disabled, banExpires: null })
		.where(eq(authUser.id, userId));
	if (!disabled) return;
	await signOutEverywhere(tx, userId);
	await releaseOwnership(tx, userId);
	// 恢复账号不会让旧令牌复活，需本人重新签发。
	await tx
		.update(apiToken)
		.set({ revokedAt: sql`now()` })
		.where(and(eq(apiToken.userId, userId), isNull(apiToken.revokedAt)));
}

/** 命令行维护账号：没有登录的操作人，其余与账号页走同一套修改与审计。 */
export async function manageAccount(change: AccountChange): Promise<string> {
	const username = checkedUsername(change.username);
	switch (change.action) {
		case "create": {
			const account = {
				username,
				name: change.name ?? "",
				poolAccess: poolAccessOf(
					change.poolAccess ?? (moduleEnabled("pool") ? "operate" : "none"),
				),
				role: roleOf(change.role ?? "user"),
				password: await hashed(change.password),
				orgs: checkedOrgs(change.orgs),
			};
			const id = await db.transaction((tx) => addAccount(tx, null, account));
			if (!id) throw new DomainError("用户名已存在");
			break;
		}
		case "reset-password": {
			const password = await hashed(change.password);
			await changeUser(null, username, "reset-password", (tx, userId) =>
				setPassword(tx, userId, password),
			);
			break;
		}
		case "set-role": {
			const role = roleOf(change.role);
			await changeUser(
				null,
				username,
				isAdmin(role) ? "grant-admin" : "revoke-admin",
				(tx, userId) => setRole(tx, userId, role),
			);
			break;
		}
		case "set-pool-access": {
			const externalPoolAccess = poolAccessOf(change.poolAccess);
			await changeUser(null, username, "set-scope", (tx, id, role) =>
				setPoolAccess(tx, id, role, externalPoolAccess),
			);
			break;
		}
		case "set-scope": {
			const orgs = checkedOrgs(change.orgs);
			await changeUser(null, username, "set-scope", (tx, userId) =>
				setScope(tx, userId, orgs),
			);
			break;
		}
		case "disable":
		case "enable": {
			const disabled = change.action === "disable";
			await changeUser(
				null,
				username,
				disabled ? "disable-account" : "enable-account",
				(tx, userId) => setDisabled(tx, userId, disabled),
			);
			break;
		}
	}
	return username;
}

const LOCKED = {
	id: authUser.id,
	username: authUser.username,
	role: authUser.role,
	poolAccess: authUser.externalPoolAccess,
	banned: authUser.banned,
};

/** 在事务内复核操作人状态：并发互相降权或停用时，后获取锁的事务会看到最新状态，从而保证库内至少保留一名在用管理员。 */
function checkActor(
	actor:
		| { role: string | null; poolAccess: PoolAccess; banned: boolean | null }
		| undefined,
) {
	if (
		!actor ||
		actor.banned ||
		!abilitiesOf(actor, enabledModules())["account:manage"]
	)
		throw new DomainError("只有在用的管理员能管理账号");
}

const operator = (adminId: string | null) => ({
	userId: adminId,
	origin: adminId === null ? SYSTEM_ORIGIN : UI_ORIGIN,
});

/**
 * 账号页与命令行改账号都走这里，修改与审计同在一个事务。adminId 为空是命令行维护：没有操作人可核对。
 * 按 id 升序同时锁定操作人与目标账号以防死锁。
 */
function changeUser(
	adminId: string | null,
	username: string,
	action: AccountAction,
	change: (tx: Tx, userId: string, role: string | null) => Promise<void>,
) {
	const target = checkedUsername(username);
	return db.transaction(async (tx) => {
		const locked = await tx
			.select(LOCKED)
			.from(authUser)
			.where(
				adminId === null
					? eq(authUser.username, target)
					: or(eq(authUser.id, adminId), eq(authUser.username, target)),
			)
			.orderBy(authUser.id)
			.for("update");
		if (adminId !== null) checkActor(locked.find((row) => row.id === adminId));
		const account = locked.find((row) => row.username === target);
		if (!account) throw new DomainError("用户名不存在");
		if (account.id === adminId)
			throw new DomainError("不能在账号页改自己的账号");
		await change(tx, account.id, account.role);
		await recordAccount(tx, {
			...operator(adminId),
			action,
			accountId: account.id,
		});
	});
}

/** 建账号并记审计；用户名已被占用时返回空，什么都不写。 */
async function addAccount(tx: Tx, adminId: string | null, account: NewAccount) {
	const id = await insertAccount(tx, account);
	if (!id) return null;
	await recordAccount(tx, {
		...operator(adminId),
		action: "create-account",
		accountId: id,
	});
	if (isAdmin(account.role))
		await recordAccount(tx, {
			...operator(adminId),
			action: "grant-admin",
			accountId: id,
		});
	return id;
}

export async function createUser(
	adminId: string,
	username: string,
	name: string,
	admin: boolean,
	orgs: readonly string[],
	poolAccess: PoolAccess,
): Promise<string | null> {
	const password = generatedPassword();
	const account = {
		username: checkedUsername(username),
		name,
		role: roleFor(admin),
		poolAccess,
		password: await hashPassword(password),
		orgs: checkedOrgs(orgs),
	};
	await onTree(account.orgs);
	return db.transaction(async (tx) => {
		const [actor] = await tx
			.select(LOCKED)
			.from(authUser)
			.where(eq(authUser.id, adminId))
			.for("update");
		checkActor(actor);
		return (await addAccount(tx, adminId, account)) ? password : null;
	});
}

export async function resetUserPassword(
	adminId: string,
	username: string,
): Promise<string> {
	const password = generatedPassword();
	const hash = await hashPassword(password);
	await changeUser(adminId, username, "reset-password", (tx, userId) =>
		setPassword(tx, userId, hash),
	);
	return password;
}

export async function setUserRole(
	adminId: string,
	username: string,
	admin: boolean,
) {
	await changeUser(
		adminId,
		username,
		admin ? "grant-admin" : "revoke-admin",
		(tx, userId) => setRole(tx, userId, roleFor(admin)),
	);
}

export async function setUserScope(
	adminId: string,
	username: string,
	orgs: readonly string[],
	poolAccess: PoolAccess,
) {
	const checked = checkedOrgs(orgs);
	await onTree(checked);
	await changeUser(adminId, username, "set-scope", async (tx, userId, role) => {
		await setScope(tx, userId, checked);
		await setPoolAccess(tx, userId, role, poolAccess);
	});
}

export async function setUserDisabled(
	adminId: string,
	username: string,
	disabled: boolean,
) {
	await changeUser(
		adminId,
		username,
		disabled ? "disable-account" : "enable-account",
		(tx, userId) => setDisabled(tx, userId, disabled),
	);
}

export async function listAccounts(
	needle: string,
	page: unknown,
): Promise<TablePage<AccountRow>> {
	const pattern = `%${escapeLike(needle.trim())}%`;
	const from = "from auth_user where username ilike $1 or name ilike $1";
	// 数据范围与可见人数先按本页账号各聚合一次，再接回账号行，不逐行各查一遍。
	return withReadSnapshot("all", async (client) => {
		const found = await client.query<{ n: string }>(
			`select count(*) as n ${from}`,
			[pattern],
		);
		const total = Number(found.rows[0]?.n ?? 0);
		const at = pageAt(total, page);
		const { rows } = await client.query<{
			username: string;
			name: string;
			role: string | null;
			external_pool_access: PoolAccess;
			banned: boolean | null;
			orgs: string[];
			people: number;
		}>(
			`with shown as (select id, username, name, role, external_pool_access, banned ${from}
					order by username limit ${at.limit} offset ${at.offset}),
				scopes as (select s.user_id, array_agg(s.org_path order by s.org_path) as orgs
					from account_scope s where s.user_id in (select id from shown) group by s.user_id),
				reach as (select m.user_id, count(*)::int as people
					from scope_member m where m.user_id in (select id from shown) group by m.user_id)
			select u.username, u.name, u.role, u.external_pool_access, u.banned,
				coalesce(scopes.orgs, '{}') as orgs, coalesce(reach.people, 0) as people
			from shown u left join scopes on scopes.user_id = u.id left join reach on reach.user_id = u.id
			order by u.username`,
			[pattern],
		);
		return tablePage(
			rows.map((row) => ({
				username: row.username,
				name: row.name,
				admin: isAdmin(row.role),
				poolAccess: effectivePoolAccess(row.role, row.external_pool_access),
				disabled: row.banned === true,
				orgs: row.orgs,
				people: row.people,
			})),
			total,
			at,
		);
	});
}

export async function accountOrgs(userId: string): Promise<string[]> {
	const rows = await db
		.select({ org: accountScope.orgPath })
		.from(accountScope)
		.where(eq(accountScope.userId, userId))
		.orderBy(accountScope.orgPath);
	return rows.map((row) => row.org);
}

export async function organizations(account?: string): Promise<OrgNode[]> {
	return withReadSnapshot(account ? { account } : "all", async (client) => {
		const { rows } = await client.query<{ path: string }>(
			`select distinct org_path as path from profile_source
			where source_kind = 'hris' and org_path <> ''`,
		);
		const tree = orgTree(rows.map((row) => row.path));
		if (!account) return tree;
		const scopes = (
			await client.query<{ org_path: string }>(
				"select org_path from account_scope where user_id=$1",
				[account],
			)
		).rows;
		return tree.filter((node) =>
			scopes.some((s) => within(node.path, s.org_path)),
		);
	});
}

export async function changeOwnPassword(
	headers: Headers,
	current: string,
	next: string,
): Promise<PasswordRefusal | null> {
	if (!validLength(next)) return "length";
	// 超过长度上限的密码不可能合法，提前拒绝以避免多余哈希计算
	if (current.length > PASSWORD_MAX) return "wrong";
	try {
		await getAuth().api.changePassword({
			headers,
			body: {
				currentPassword: current,
				newPassword: next,
				revokeOtherSessions: true,
			},
		});
	} catch (error) {
		if (error instanceof APIError && error.body?.code === "INVALID_PASSWORD")
			return "wrong";
		throw error;
	}
	return null;
}
