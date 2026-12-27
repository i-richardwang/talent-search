import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createMiddleware, executeMiddleware } from "@tanstack/react-start";
import { createServerEntry } from "@tanstack/react-start/server";
import { runWithStartContext } from "@tanstack/start-storage-context";
import {
	ABILITIES,
	type Ability,
	abilitiesOf,
	isAdmin,
	loginDestination,
	POOL_ACCESS,
	type PoolAccess,
} from "#/kernel/auth";
import { DomainError } from "#/kernel/errors";
import { ALL_MODULES, EDITION_MANIFEST } from "#/kernel/modules";
import {
	CAN_OPERATE_POOL,
	CAN_READ_POOL,
	canCollaborateListSql,
	isAdminSql,
} from "#/platform/db/access";
import { ORG, seed, setup } from "./fixture";

const teardown = await setup();
after(teardown);
process.env.BETTER_AUTH_SECRET =
	"synthetic-auth-test-secret-at-least-32-characters";
process.env.BETTER_AUTH_URL = "http://localhost:3100";

const { getAuth, handleAuth } = await import("#/platform/auth/auth");
const { authenticated, requireAbility } = await import(
	"#/surfaces/rpc/auth-functions"
);
const { requireViewer, viewer } = await import("#/platform/auth/access");
const {
	changeOwnPassword,
	createUser,
	listAccounts,
	manageAccount,
	resetUserPassword,
	setUserDisabled,
	setUserRole,
	setUserScope,
} = await import("#/capabilities/admin/accounts");
const { listAudit } = await import("#/platform/audit/audit");
const { pool } = await import("#/platform/db");
const PASSWORD = "Synthetic-login-42!";
const ORIGIN = "http://localhost:3100";
let requestNumber = 0;

function request(path: string, body?: unknown, cookie = "", origin = ORIGIN) {
	return handleAuth(
		new Request(`${ORIGIN}/api/auth${path}`, {
			method: body === undefined ? "GET" : "POST",
			headers: {
				"content-type": "application/json",
				origin,
				cookie,
				"x-forwarded-for": `192.0.2.${++requestNumber}`,
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		}),
	);
}

async function login(username: string, password = PASSWORD) {
	const response = await request("/sign-in/username", {
		username,
		password,
		role: "admin",
	});
	assert.equal(response.status, 200, await response.clone().text());
	const cookie = response.headers
		.getSetCookie()
		.map((c) => c.split(";")[0])
		.join("; ");
	assert.match(cookie, /session_token=/);
	assert.match(response.headers.get("set-cookie") ?? "", /HttpOnly/i);
	return new Headers({ cookie });
}

test("普通账号、管理员和未登录访问者的功能能力", () => {
	const granted = (account: Parameters<typeof abilitiesOf>[0]) => {
		const abilities = abilitiesOf(account, ALL_MODULES);
		return ABILITIES.filter((ability) => abilities[ability]);
	};
	const member = ["list:read", "list:write"] as const;
	const channels = ["copilot:use", "token:manage"] as const;
	assert.deepEqual(granted(null), []);
	assert.deepEqual(granted({ role: "user", poolAccess: "none" }), [
		...member,
		"list:collaborate",
		...channels,
	]);
	assert.deepEqual(granted({ role: "user", poolAccess: "read" }), [
		"pool:read",
		...member,
		...channels,
	]);
	assert.deepEqual(granted({ role: "user", poolAccess: "operate" }), [
		"pool:read",
		"pool:followups:read",
		"pool:operate",
		...member,
		"list:collaborate",
		...channels,
	]);
	for (const poolAccess of POOL_ACCESS)
		assert.deepEqual(granted({ role: "admin", poolAccess }), ABILITIES);
});

test("SQL 与功能能力对管理员、外部人才库读写和共享清单协作的判定一致", async () => {
	const { rows } = await pool.query<{
		role: string | null;
		admin: boolean;
		poolAccess: PoolAccess;
		read: boolean;
		operate: boolean;
		collaborate: boolean;
		collaborateNoPool: boolean;
	}>(
		`select u.role, (${isAdminSql("u")}) is true as admin, u.external_pool_access as "poolAccess",
		(${CAN_READ_POOL}) is true as read, (${CAN_OPERATE_POOL}) is true as operate,
		(${canCollaborateListSql("u", true)}) is true as collaborate,
		(${canCollaborateListSql("u", false)}) is true as "collaborateNoPool"
		from unnest($1::text[]) r(role) cross join unnest($2::text[]) a(access)
		cross join lateral (select r.role, a.access as external_pool_access) u`,
		[[null, "user", "admin", "user,admin"], POOL_ACCESS],
	);
	for (const row of rows) {
		const abilities = abilitiesOf(row, ALL_MODULES);
		const sourcingOnly = abilitiesOf(row, EDITION_MANIFEST.sourcing.modules);
		assert.equal(row.admin, isAdmin(row.role));
		assert.equal(row.read, abilities["pool:read"]);
		assert.equal(row.operate, abilities["pool:operate"]);
		assert.equal(row.collaborate, abilities["list:collaborate"]);
		assert.equal(row.collaborateNoPool, sourcingOnly["list:collaborate"]);
	}
});

test("能力中间件检查会话，按当前能力放行并传入查看者", async () => {
	async function check(ability: Ability, headers = new Headers()) {
		const entry = createServerEntry({
			fetch: (request) =>
				runWithStartContext(
					{
						request,
						handlerType: "serverFn",
						startOptions: {},
						contextAfterGlobalMiddlewares: {},
						getRouter: () => {
							throw new Error("此测试不使用路由");
						},
					},
					async () => {
						const result = await executeMiddleware(
							[requireAbility(ability)],
							"server",
							{
								method: "GET",
								data: undefined,
								serverFnMeta: { id: "test" },
							},
						);
						if (result.error instanceof Response) return result.error;
						if (result.error) throw result.error;
						return Response.json(result.context.viewer.username);
					},
				),
		});
		return entry.fetch(new Request(ORIGIN, { headers }));
	}
	assert.equal((await check("list:read")).status, 401);
	const username = "sample.abilities";
	await manageAccount({
		action: "create",
		username,
		orgs: [ORG],
		password: PASSWORD,
		poolAccess: "read",
	});
	const headers = await login(username);
	assert.equal(await (await check("list:read", headers)).json(), username);
	assert.equal((await check("list:collaborate", headers)).status, 403);
	const denied = await check("account:manage", headers);
	assert.equal(denied.status, 403);
	assert.equal(await denied.text(), "仅管理员可以操作");
	await manageAccount({
		action: "set-pool-access",
		username,
		poolAccess: "none",
	});
	assert.equal(
		await (await check("list:collaborate", headers)).json(),
		username,
	);
	assert.equal((await check("pool:read", headers)).status, 403);
});

test("已发布简历隐藏不可见原件，待核对简历先检查维护能力", async () => {
	const { Route: published } = await import("#/routes/api/resumes/$source");
	const { Route: pending } = await import("#/routes/api/resumes/pending.$task");
	const publishedHandlers = published.options.server?.handlers;
	const pendingHandlers = pending.options.server?.handlers;
	assert.ok(publishedHandlers && typeof publishedHandlers !== "function");
	assert.ok(pendingHandlers && typeof pendingHandlers !== "function");
	const original = publishedHandlers.GET;
	const draft = pendingHandlers.GET;
	assert.ok(typeof original === "function" && typeof draft === "function");
	const username = "sample.originals";
	await manageAccount({
		action: "create",
		username,
		orgs: [ORG],
		password: PASSWORD,
		poolAccess: "none",
	});
	const id = "synthetic-missing";
	const headers = await login(username);
	headers.set("host", new URL(ORIGIN).host);
	const ctx = {
		context: undefined,
		request: new Request(ORIGIN, { headers }),
		next: () => assert.fail("原件路由应直接响应"),
	};
	for (const badHeaders of [
		new Headers({ cookie: headers.get("cookie") ?? "", host: "evil.invalid" }),
		new Headers({
			cookie: headers.get("cookie") ?? "",
			host: new URL(ORIGIN).host,
			origin: "https://evil.invalid",
		}),
	]) {
		const foreign = {
			...ctx,
			request: new Request(ORIGIN, { headers: badHeaders }),
		};
		const deniedOriginal: unknown = await original({
			...foreign,
			params: { source: id },
			pathname: "/api/resumes/$source",
		});
		const deniedDraft: unknown = await draft({
			...foreign,
			params: { task: id },
			pathname: "/api/resumes/pending/$task",
		});
		assert.ok(deniedOriginal instanceof Response);
		assert.equal(deniedOriginal.status, 403);
		assert.ok(deniedDraft instanceof Response);
		assert.equal(deniedDraft.status, 403);
	}
	const hidden = await original({
		...ctx,
		params: { source: id },
		pathname: "/api/resumes/$source",
	});
	const task = () =>
		draft({
			...ctx,
			params: { task: id },
			pathname: "/api/resumes/pending/$task",
		});
	assert.ok(hidden instanceof Response);
	assert.equal(hidden.status, 404);
	await manageAccount({
		action: "set-pool-access",
		username,
		poolAccess: "read",
	});
	await assert.rejects(
		async () => task(),
		(error) => error instanceof Response && error.status === 403,
	);
	await manageAccount({
		action: "set-pool-access",
		username,
		poolAccess: "operate",
	});
	const missing = await task();
	assert.ok(missing instanceof Response);
	assert.equal(missing.status, 404);
});

test("currentUser 与 loadDeployment 均挂载 sanitized 中间件并净化未预期异常", async () => {
	const { readFileSync } = await import("node:fs");
	const { GENERIC_FAILURE } = await import("#/capabilities/errors");
	const source = readFileSync("src/surfaces/rpc/auth-functions.ts", "utf8");
	assert.match(
		source,
		/export const loadDeployment = createServerFn\(\{ method: "GET" \}\)\s*\.middleware\(\[sanitized\]\)/,
	);
	assert.match(
		source,
		/export const currentUser = createServerFn\(\{ method: "GET" \}\)\s*\.middleware\(\[sanitized\]\)/,
	);
	const [sanitizedMiddleware] = authenticated.options.middleware ?? [];
	assert.ok(sanitizedMiddleware);
	const runWith = (fn: () => unknown) =>
		runWithStartContext(
			{
				request: new Request(ORIGIN),
				handlerType: "serverFn",
				startOptions: {},
				contextAfterGlobalMiddlewares: {},
				getRouter: () => {
					throw new Error("此测试不使用路由");
				},
			},
			() =>
				executeMiddleware(
					[
						sanitizedMiddleware,
						createMiddleware({ type: "function" }).server(({ next }) =>
							next({ context: { value: fn() } }),
						),
					],
					"server",
					{
						method: "GET",
						data: undefined,
						serverFnMeta: { id: "test-sanitize" },
					},
				),
		);
	assert.equal(
		((await runWith(() => null)).context as { value?: unknown }).value,
		null,
	);
	const leaked = await runWith(() => {
		throw new Error("SELECT secret FROM pg_shadow");
	});
	assert.ok(leaked.error instanceof Error);
	assert.equal(leaked.error.message, GENERIC_FAILURE);
	assert.doesNotMatch(leaked.error.message, /pg_shadow|SELECT/);
	const domain = await runWith(() => {
		throw new DomainError("业务拒绝");
	});
	assert.ok(domain.error instanceof DomainError);
	assert.equal(domain.error.message, "业务拒绝");
	const response = await runWith(() => {
		throw new Response("forbidden", { status: 403 });
	});
	assert.ok(response.error instanceof Response);
	assert.equal(response.error.status, 403);
});

test("只接受本站返回地址，角色必须完整匹配", () => {
	assert.equal(
		loginDestination("/data?q=sample%20user&page=2#detail"),
		"/data?q=sample%20user&page=2#detail",
	);
	for (const input of [
		undefined,
		"https://evil.example",
		"//evil.example",
		"/\\evil.example",
		"/%2fevil.example",
		"/%5cevil.example",
		"/%0a/evil.example",
		"/login",
		"/api/auth/sign-out",
		"/foo/../login",
		"/%",
	])
		assert.equal(loginDestination(input), "/");
	assert.equal(isAdmin("admin"), true);
	for (const role of [
		undefined,
		null,
		"user",
		"user,admin",
		"superadmin",
		"admin-copy",
	])
		assert.equal(isAdmin(role), false);
});

test("账号生命周期与权限检查不改变已有语料、抽取结果或词表", async () => {
	await seed([
		{
			personId: "synthetic-1",
			name: "合成员工",
			segments: [
				{
					kind: "external",
					title: "工程师",
					months: 20,
					description: "开发合成系统",
					extracted: { skills: ["合成技能"] },
				},
			],
		},
	]);
	await pool.query(
		"insert into term (word, canonical, parent, reviewed_at) values ('合成技能', '合成技能', null, now())",
	);
	await pool.query(
		"update experience set extract_applied = 'extract-v1:synthetic-derived'",
	);
	const corpus = async () => {
		const tables = [
			"person",
			"employment",
			"person_identity",
			"profile_source",
			"experience",
			"experience_phrase",
			"phrase",
			"term",
		];
		return Promise.all(
			tables.map(
				async (table) =>
					(
						await pool.query(
							`select to_jsonb(t) as row from ${table} t order by to_jsonb(t)::text`,
						)
					).rows,
			),
		);
	};
	const path = await pool.query<{ local: boolean }>(
		"select current_schemas(false) = array[current_schema()] as local",
	);
	assert.equal(path.rows[0]?.local, true);
	const before = await corpus();
	assert.equal(await viewer(new Headers()), null);
	await assert.rejects(
		requireViewer(
			new Headers({
				cookie: "better-auth.session_token=forged",
				"x-role": "admin",
			}),
		),
		(e: unknown) => e instanceof Response && e.status === 401,
	);
	await assert.rejects(
		manageAccount({
			action: "create",
			orgs: [ORG],
			username: "weak",
			password: "short",
		}),
		/密码/,
	);
	await manageAccount({
		action: "create",
		orgs: [ORG],
		username: "Sample.User",
		password: PASSWORD,
	});
	await manageAccount({
		action: "create",
		orgs: [ORG],
		username: "sample.admin",
		role: "admin",
		password: PASSWORD,
	});
	await assert.rejects(
		manageAccount({
			action: "create",
			orgs: [ORG],
			username: "SAMPLE.USER",
			password: PASSWORD,
		}),
	);
	const userHeaders = await login("SAMPLE.USER");
	const adminHeaders = await login("sample.admin");
	assert.equal(
		(await requireViewer(userHeaders)).admin,
		false,
		"登录载荷不能提权",
	);
	await assert.rejects(
		requireViewer(userHeaders, "account:manage"),
		(e: unknown) => e instanceof Response && e.status === 403,
	);
	assert.equal(
		(await requireViewer(adminHeaders, "account:manage")).name,
		"sample.admin",
	);
	await pool.query(
		"update auth_user set role = 'user' where username = 'sample.admin'",
	);
	await assert.rejects(
		requireViewer(adminHeaders, "account:manage"),
		(e: unknown) => e instanceof Response && e.status === 403,
	);
	await pool.query(
		"update auth_user set banned = true where username = 'sample.admin'",
	);
	assert.equal(await viewer(adminHeaders), null);
	await pool.query(
		"update auth_user set banned = false where username = 'sample.admin'",
	);
	await pool.query(
		`update auth_session set expires_at = now() - interval '1 minute'
		 where user_id = (select id from auth_user where username = 'sample.admin')`,
	);
	assert.equal(await viewer(adminHeaders), null);

	const wrong = await request("/sign-in/username", {
		username: "sample.user",
		password: "not-the-password",
	});
	assert.equal(wrong.status, 401);
	const crossSite = await request(
		"/sign-in/username",
		{ username: "sample.user", password: PASSWORD },
		userHeaders.get("cookie") ?? "",
		"https://evil.example",
	);
	assert.equal(crossSite.status, 403);
	for (const path of [
		"/sign-up/email",
		"/sign-in/email",
		"/admin/create-user",
		"/admin/set-role",
		"/is-username-available",
	])
		assert.equal(
			(
				await request(path, {
					username: "intruder",
					password: PASSWORD,
					role: "admin",
				})
			).status,
			404,
		);
	await assert.rejects(
		getAuth().api.signUpEmail({
			body: {
				email: "synthetic@example.invalid",
				name: "Synthetic",
				password: PASSWORD,
			},
		}),
	);

	const replacement = "Replacement-synthetic-42!";
	await manageAccount({
		action: "reset-password",
		username: "sample.user",
		password: replacement,
	});
	assert.equal(await viewer(userHeaders), null);
	assert.equal(
		(
			await request("/sign-in/username", {
				username: "sample.user",
				password: PASSWORD,
			})
		).status,
		401,
	);
	const fresh = await login("sample.user", replacement);
	assert.equal((await requireViewer(fresh)).name, "sample.user");
	assert.equal(
		(await request("/sign-out", {}, fresh.get("cookie") ?? "")).status,
		200,
	);
	assert.equal(await viewer(fresh), null);
	assert.deepEqual(await corpus(), before);
});

test("停用撤销登录并挡住再登录，恢复后照常；改角色下一次请求生效；账号不删除", async () => {
	await manageAccount({
		action: "create",
		orgs: [ORG],
		username: "leaving.user",
		name: "合成离职同事",
		password: PASSWORD,
	});
	const headers = await login("leaving.user");
	await manageAccount({ action: "disable", username: "Leaving.User" });
	assert.equal(await viewer(headers), null);
	const refused = await request("/sign-in/username", {
		username: "leaving.user",
		password: PASSWORD,
	});
	assert.notEqual(refused.status, 200);
	assert.equal(refused.headers.getSetCookie().length, 0);
	assert.deepEqual((await listAccounts("离职", 1)).rows, [
		{
			username: "leaving.user",
			name: "合成离职同事",
			admin: false,
			poolAccess: "operate",
			disabled: true,
			orgs: [ORG],
			people: 0,
		},
	]);

	await manageAccount({ action: "enable", username: "leaving.user" });
	assert.equal((await listAccounts("离职", 1)).rows[0]?.people, 1);
	const back = await login("leaving.user");
	await manageAccount({
		action: "set-role",
		username: "leaving.user",
		role: "admin",
	});
	assert.equal((await requireViewer(back, "account:manage")).admin, true);
	await manageAccount({
		action: "set-role",
		username: "leaving.user",
		role: "user",
	});
	await assert.rejects(
		requireViewer(back, "account:manage"),
		(e: unknown) => e instanceof Response && e.status === 403,
	);
	await assert.rejects(
		manageAccount({
			action: "set-role",
			username: "leaving.user",
			role: "owner",
		}),
		/角色/,
	);
	await assert.rejects(
		manageAccount({ action: "disable", username: "nobody.here" }),
		/用户名不存在/,
	);
});

test("改自己的密码要当前密码；改完别处的登录失效，旧密码不能再用", async () => {
	await manageAccount({
		action: "create",
		orgs: [ORG],
		username: "changing.user",
		password: PASSWORD,
	});
	const here = await login("changing.user");
	const elsewhere = await login("changing.user");
	const next = "Changed-synthetic-42!";
	assert.equal(
		await changeOwnPassword(here, "not-the-password", next),
		"wrong",
	);
	assert.equal(await changeOwnPassword(here, PASSWORD, "short"), "length");
	assert.ok(await viewer(elsewhere), "没改成时别处的登录还在");
	assert.equal(await changeOwnPassword(here, PASSWORD, next), null);
	assert.equal(await viewer(elsewhere), null);
	assert.equal(
		(
			await request("/sign-in/username", {
				username: "changing.user",
				password: PASSWORD,
			})
		).status,
		401,
	);
	await login("changing.user", next);
	assert.equal(
		(
			await request(
				"/change-password",
				{ currentPassword: next, newPassword: PASSWORD },
				here.get("cookie") ?? "",
			)
		).status,
		404,
		"认证接口不直接开放改密码：只走服务端函数，由它撤销别处的登录",
	);
});

test("账号页管别人的账号：建号和重置交出生成的密码，改角色、停用恢复照常，自己的账号动不了，每件都记进操作记录", async () => {
	await manageAccount({
		action: "create",
		orgs: [ORG],
		username: "page.admin",
		name: "合成管理员",
		role: "admin",
		password: PASSWORD,
	});
	const adminId = (
		await pool.query<{ id: string }>(
			"select id from auth_user where username = 'page.admin'",
		)
	).rows[0]?.id;
	assert.ok(adminId);

	await seed([
		{
			personId: "P1",
			name: "合成员工甲",
			org: `${ORG}>出行事业部>运营部`,
			segments: [],
		},
		{
			personId: "P2",
			name: "合成员工乙",
			org: `${ORG}>金融事业部`,
			segments: [],
		},
	]);
	const moving = `${ORG}>出行事业部`;
	await assert.rejects(
		createUser(adminId, "page.user", "", false, [], "operate"),
		/数据范围/,
		"建账号必须给数据范围",
	);
	await assert.rejects(
		createUser(
			adminId,
			"page.user",
			"",
			false,
			[`${ORG}>没有这个部门`],
			"operate",
		),
		/组织树上没有/,
	);
	const initial = await createUser(
		adminId,
		" Page.User ",
		"",
		false,
		[` ${moving} > 运营部 `, moving],
		"operate",
	);
	assert.ok(initial && initial.length === 16);
	assert.equal(
		await createUser(adminId, "PAGE.USER", "合成重名", false, [ORG], "operate"),
		null,
	);
	await assert.rejects(
		createUser(adminId, "x", "", false, [ORG], "operate"),
		/用户名/,
	);
	assert.deepEqual((await listAccounts("page.user", 1)).rows, [
		{
			username: "page.user",
			name: "page.user",
			admin: false,
			poolAccess: "operate",
			disabled: false,
			orgs: [moving],
			people: 1,
		},
	]);
	await setUserScope(
		adminId,
		"page.user",
		[`${ORG}>金融事业部`, moving],
		"read",
	);
	assert.equal((await listAccounts("page.user", 1)).rows[0]?.people, 2);
	const headers = await login("page.user", initial);
	const reader = await requireViewer(headers, "pool:read");
	assert.equal(reader.abilities["pool:operate"], false);
	assert.equal(reader.admin, false);

	const replacement = await resetUserPassword(adminId, "page.user");
	assert.notEqual(replacement, initial);
	assert.equal(await viewer(headers), null, "重置撤销原来的登录");
	assert.equal(
		(
			await request("/sign-in/username", {
				username: "page.user",
				password: initial,
			})
		).status,
		401,
	);
	const again = await login("page.user", replacement);
	await setUserDisabled(adminId, "page.user", true);
	assert.equal(await viewer(again), null, "停用撤销登录");
	await setUserDisabled(adminId, "page.user", false);
	const back = await login("page.user", replacement);
	await setUserRole(adminId, "page.user", true);
	assert.equal(
		(await requireViewer(back, "account:manage")).admin,
		true,
		"下一次请求就是管理员",
	);
	await manageAccount({
		action: "set-pool-access",
		username: "page.user",
		poolAccess: "none",
	});
	await setUserRole(adminId, "page.user", false);
	assert.equal((await requireViewer(back, "pool:operate")).admin, false);

	const second = await createUser(
		adminId,
		"page.second",
		"合成第二管理员",
		true,
		[ORG],
		"none",
	);
	assert.ok(second);
	await setUserScope(adminId, "page.second", [ORG], "none");
	assert.equal(
		(
			await pool.query(
				"select external_pool_access from auth_user where username = $1",
				["page.second"],
			)
		).rows[0].external_pool_access,
		"operate",
	);
	assert.equal(
		(await listAccounts("page.second", 1)).rows[0]?.poolAccess,
		"operate",
	);
	assert.equal(
		(await requireViewer(await login("page.second", second), "account:manage"))
			.admin,
		true,
	);
	assert.ok(
		await resetUserPassword(adminId, "page.second"),
		"别的管理员也能管",
	);

	for (const attempt of [
		() => resetUserPassword(adminId, "page.admin"),
		() => setUserRole(adminId, "page.admin", false),
		() => setUserDisabled(adminId, "page.admin", true),
		() => setUserScope(adminId, "page.admin", [ORG], "operate"),
	])
		await assert.rejects(attempt(), /不能在账号页改自己的账号/);
	await assert.rejects(
		setUserDisabled(adminId, "nobody.here", true),
		/用户名不存在/,
	);

	assert.deepEqual(
		(await listAudit("page.", 1)).rows.map((row) => [
			row.username,
			row.action,
			row.accountUsername,
		]),
		[
			["page.admin", "reset-password", "page.second"],
			["page.admin", "set-scope", "page.second"],
			["page.admin", "grant-admin", "page.second"],
			["page.admin", "create-account", "page.second"],
			["page.admin", "revoke-admin", "page.user"],
			["", "set-scope", "page.user"],
			["page.admin", "grant-admin", "page.user"],
			["page.admin", "enable-account", "page.user"],
			["page.admin", "disable-account", "page.user"],
			["page.admin", "reset-password", "page.user"],
			["page.admin", "set-scope", "page.user"],
			["page.admin", "create-account", "page.user"],
			["", "grant-admin", "page.admin"],
			["", "create-account", "page.admin"],
		],
		"被拒绝和没建成的不留痕，命令行维护同样留痕",
	);
});

test("两个管理员同时互相取消管理员：一个成，一个被拒，总剩一个管理员", async () => {
	const admin = async (username: string) => {
		await manageAccount({
			action: "create",
			orgs: [ORG],
			username,
			role: "admin",
			password: PASSWORD,
		});
		const { rows } = await pool.query<{ id: string }>(
			"select id from auth_user where username = $1",
			[username],
		);
		const id = rows[0]?.id;
		assert.ok(id);
		return id;
	};
	const a = await admin("duel.a");
	const b = await admin("duel.b");
	const outcomes = await Promise.allSettled([
		setUserRole(a, "duel.b", false),
		setUserRole(b, "duel.a", false),
	]);
	assert.deepEqual(outcomes.map((o) => o.status).sort(), [
		"fulfilled",
		"rejected",
	]);
	for (const outcome of outcomes)
		if (outcome.status === "rejected")
			assert.match(String(outcome.reason), /只有在用的管理员能管理账号/);
	const { rows } = await pool.query<{ n: number }>(
		"select count(*)::int as n from auth_user where username like 'duel.%' and role = 'admin'",
	);
	assert.equal(rows[0]?.n, 1);
});

test("同一来源连续尝试登录会被限流", async () => {
	const statuses: number[] = [];
	for (let i = 0; i < 6; i++) {
		const response = await handleAuth(
			new Request(`${ORIGIN}/api/auth/sign-in/username`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					origin: ORIGIN,
					"x-forwarded-for": "192.0.2.250",
				},
				body: JSON.stringify({ username: "missing.user", password: PASSWORD }),
			}),
		);
		statuses.push(response.status);
		if (response.status === 429) break;
	}
	assert.equal(statuses[0], 401);
	assert.equal(statuses.at(-1), 429);
});
