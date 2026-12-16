import "@tanstack/react-start/server-only";
import { randomInt, randomUUID } from "node:crypto";
import { APIError } from "better-auth/api";
import { hashPassword } from "better-auth/crypto";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import type { AccountAction } from "#/kernel/audit";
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
import { type OrgNode, orgsOf, orgTree, within } from "#/kernel/org";
import { pageAt, type TablePage, tablePage } from "#/kernel/paging";
import { escapeLike } from "#/kernel/sql";
import { recordAccount } from "#/platform/audit/audit";
import { getAuth } from "#/platform/auth/auth";
import { db } from "#/platform/db";
import {
	accountScope,
	apiToken,
	authAccount,
	authSession,
	authUser,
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
		throw new Error("用户名须为 3–30 个英文字母、数字、下划线或点");
	return username;
}

type Role = "user" | "admin";

function roleOf(raw: string): Role {
	if (raw !== "user" && raw !== "admin")
		throw new Error("角色只能是 user 或 admin");
	return raw;
}

const roleFor = (admin: boolean): Role => (admin ? "admin" : "user");

const validLength = (password: string) =>
	password.length >= PASSWORD_MIN && password.length <= PASSWORD_MAX;

/** 密码哈希耗时较长，应在获取行锁前计算。 */
async function hashed(password: string) {
	if (!validLength(password))
		throw new Error(`密码须为 ${PASSWORD_MIN}–${PASSWORD_MAX} 个字符`);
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
	if (!orgs) throw new Error("数据范围至少要有一个组织");
	return orgs;
}

/** CLI 入口不走此校验，以便首次同步前创建初始管理员。 */
async function onTree(orgs: readonly string[]) {
	const tree = new Set((await organizations()).map((node) => node.path));
	const unknown = orgs.filter((org) => !tree.has(org));
	if (unknown.length > 0)
		throw new Error(`组织树上没有：${unknown.join("、")}`);
}

async function setScope(tx: Tx, userId: string, orgs: readonly string[]) {
	await tx.delete(accountScope).where(eq(accountScope.userId, userId));
	await tx
		.insert(accountScope)
		.values(orgs.map((orgPath) => ({ userId, orgPath })));
}

async function setPoolAccess(
	tx: Tx,
	id: string,
	role: string | null,
	access: PoolAccess,
) {
	await tx
		.update(authUser)
		.set({ externalPoolAccess: effectivePoolAccess(role, access) })
		.where(eq(authUser.id, id));
}

async function insertAccount(tx: Tx, account: NewAccount) {
	const name = account.name.trim() || account.username;
	if (name.length > NAME_MAX)
		throw new Error(`显示名称不能超过 ${NAME_MAX} 个字符`);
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

function withAccount(
	username: string,
	change: (tx: Tx, userId: string, role: string | null) => Promise<void>,
) {
	return db.transaction(async (tx) => {
		const [account] = await tx
			.select({ id: authUser.id, role: authUser.role })
			.from(authUser)
			.where(eq(authUser.username, username))
			.for("update");
		if (!account) throw new Error("用户名不存在");
		await change(tx, account.id, account.role);
	});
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
	if (!changed.length) throw new Error("账号没有密码凭据，未作修改");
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
	// 恢复账号不会让旧令牌复活，需本人重新签发。
	await tx
		.update(apiToken)
		.set({ revokedAt: sql`now()` })
		.where(and(eq(apiToken.userId, userId), isNull(apiToken.revokedAt)));
}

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
			const id = await db.transaction((tx) => insertAccount(tx, account));
			if (!id) throw new Error("用户名已存在");
			break;
		}
		case "reset-password": {
			const password = await hashed(change.password);
			await withAccount(username, (tx, userId) =>
				setPassword(tx, userId, password),
			);
			break;
		}
		case "set-role": {
			const role = roleOf(change.role);
			await withAccount(username, (tx, userId) => setRole(tx, userId, role));
			break;
		}
		case "set-pool-access": {
			const externalPoolAccess = poolAccessOf(change.poolAccess);
			await withAccount(username, (tx, id, role) =>
				setPoolAccess(tx, id, role, externalPoolAccess),
			);
			break;
		}
		case "set-scope": {
			const orgs = checkedOrgs(change.orgs);
			await withAccount(username, (tx, userId) => setScope(tx, userId, orgs));
			break;
		}
		case "disable":
		case "enable":
			await withAccount(username, (tx, userId) =>
				setDisabled(tx, userId, change.action === "disable"),
			);
			break;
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
		throw new Error("只有在用的管理员能管理账号");
}

/** 按 id 升序同时锁定操作人与目标账号以防死锁。 */
function changeUser(
	adminId: string,
	username: string,
	action: AccountAction,
	change: (tx: Tx, userId: string, role: string | null) => Promise<void>,
) {
	const target = checkedUsername(username);
	return db.transaction(async (tx) => {
		const locked = await tx
			.select(LOCKED)
			.from(authUser)
			.where(or(eq(authUser.id, adminId), eq(authUser.username, target)))
			.orderBy(authUser.id)
			.for("update");
		checkActor(locked.find((row) => row.id === adminId));
		const account = locked.find((row) => row.username === target);
		if (!account) throw new Error("用户名不存在");
		if (account.id === adminId) throw new Error("不能在账号页改自己的账号");
		await change(tx, account.id, account.role);
		await recordAccount(tx, adminId, action, account.id);
	});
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
		const id = await insertAccount(tx, account);
		if (!id) return null;
		await recordAccount(tx, adminId, "create-account", id);
		if (admin) await recordAccount(tx, adminId, "grant-admin", id);
		return password;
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

export type AccountRow = {
	poolAccess: PoolAccess;
	username: string;
	name: string;
	admin: boolean;
	disabled: boolean;
	orgs: string[];
	people: number;
};

export async function listAccounts(
	needle: string,
	page: unknown,
): Promise<TablePage<AccountRow>> {
	const pattern = `%${escapeLike(needle.trim())}%`;
	const from = "from auth_user where username ilike $1 or name ilike $1";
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
			`select u.username, u.name, u.role, u.external_pool_access, u.banned,
				array(select org_path from account_scope s
					where s.user_id = u.id order by org_path) as orgs,
				(select count(*)::int from scope_member m where m.user_id = u.id) as people
			from (select * ${from}
				order by username
				limit ${at.limit} offset ${at.offset}) u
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
			`select distinct cur_dept_path as path from employment
			where cur_dept_path <> ''`,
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

export type PasswordRefusal = "wrong" | "length";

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
