import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, test } from "node:test";
import { PUBLIC_RANGE } from "#/kernel/visibility";
import type { WorkspaceOp } from "#/kernel/workspace-ops";
import { account, addExternalCandidate, ORG, seed, setup } from "./fixture";

const stop = await setup();
after(stop);

const { pool } = await import("#/platform/db");
const { actorOf } = await import("#/platform/auth/access");
const { poolAccessOf } = await import("#/kernel/auth");
const { setUserDisabled, setUserScope } = await import(
	"#/capabilities/admin/accounts"
);
const { authenticateApiToken, createApiToken, listApiTokens, revokeApiToken } =
	await import("#/platform/auth/api-tokens");
const {
	planCommands: plan,
	commitCommands: commit,
	submitCommand,
	runCommand,
} = await import("#/capabilities/executor");
const { listAudit } = await import("#/platform/audit/audit");

/** 多数断言只看逐项预检；要看指纹的用例直接调 plan。 */
const planCommands = async (...args: Parameters<typeof plan>) =>
	(await plan(...args)).items;
const commitCommands = async (...args: Parameters<typeof commit>) => {
	const outcome = await commit(...args);
	assert.ok(outcome.status === "committed", outcome.status);
	return outcome.result;
};

const TECH_ORG = `${ORG}>研发部`;
const SALES_ORG = `${ORG}>销售部`;

async function sessionOf(id: string) {
	const {
		rows: [row],
	} = await pool.query<{
		name: string;
		username: string;
		role: string | null;
		access: string;
	}>(
		"select name,username,role,external_pool_access as access from auth_user where id=$1",
		[id],
	);
	assert.ok(row);
	return actorOf(
		{ id, ...row, poolAccess: poolAccessOf(row.access) },
		{ kind: "session" },
	);
}

async function auditRows(userId: string, action: string) {
	const { rows } = await pool.query<{
		text: string | null;
		person_ids: string[] | null;
		account_id: string | null;
	}>(
		"select text,person_ids,account_id from audit_event where user_id=$1 and action=$2 order by id",
		[userId, action],
	);
	return rows;
}

test("个人访问令牌：只存摘要、明文只给一次、即时吊销、过期与停用账号联动失效、数量有上限", async () => {
	const admin = await account("pat_admin", [ORG]);
	const user = await account("pat_user", [ORG]);
	await pool.query("update auth_user set role='admin' where id=$1", [admin]);

	const read = await createApiToken(user, {
		name: "  本机助手  ",
		scope: "read",
		expiresInDays: 30,
	});
	assert.match(read.token, /^ts_[A-Za-z0-9_-]{43}$/);
	assert.equal(read.summary.name, "本机助手");
	assert.equal(read.summary.prefix, read.token.slice(0, 11));
	assert.equal(read.summary.status, "active");
	const {
		rows: [stored],
	} = await pool.query<{ token_hash: string }>(
		"select token_hash from api_token where id=$1",
		[read.summary.id],
	);
	assert.equal(
		stored?.token_hash,
		createHash("sha256").update(read.token).digest("hex"),
	);
	const listed = await listApiTokens(user);
	assert.deepEqual(
		listed.map((t) => t.id),
		[read.summary.id],
	);
	assert.ok(listed.every((t) => !("tokenHash" in t) && !("token" in t)));
	assert.ok(!JSON.stringify(listed).includes(read.token));
	assert.deepEqual(
		(await auditRows(user, "create-token")).map((r) => [r.account_id, r.text]),
		[[user, `${read.summary.prefix}（仅查看）`]],
	);

	const reader = await authenticateApiToken(read.token);
	assert.ok(reader);
	assert.equal(reader.id, user);
	assert.deepEqual(reader.auth, {
		kind: "token",
		tokenId: read.summary.id,
		prefix: read.summary.prefix,
		scope: "read",
	});
	for (const ability of ["pool:operate", "list:write"] as const)
		assert.equal(reader.abilities[ability], false, ability);
	assert.equal(reader.abilities["pool:followups:read"], true);
	assert.equal(reader.abilities["list:collaborate"], false);
	assert.equal(reader.abilities["pool:read"], true);
	const used = async () =>
		(
			await pool.query<{ at: Date | null }>(
				"select last_used_at as at from api_token where id=$1",
				[read.summary.id],
			)
		).rows[0]?.at;
	const first = await used();
	assert.ok(first);
	await authenticateApiToken(read.token);
	assert.deepEqual(await used(), first);

	assert.equal(await authenticateApiToken(`${read.token.slice(0, -1)}x`), null);
	assert.equal(await authenticateApiToken("ts_short"), null);
	assert.equal(await authenticateApiToken(read.summary.prefix), null);

	const adminToken = await createApiToken(admin, {
		name: "管理员的助手",
		scope: "operate",
		expiresInDays: null,
	});
	const adminActor = await authenticateApiToken(adminToken.token);
	assert.ok(adminActor);
	assert.equal(adminActor.admin, true);
	for (const ability of [
		"account:manage",
		"task:manage",
		"audit:read",
		"term:review",
		"copilot:use",
		"token:manage",
	] as const)
		assert.equal(adminActor.abilities[ability], false, ability);
	for (const ability of [
		"pool:operate",
		"list:write",
		"list:collaborate",
	] as const)
		assert.equal(adminActor.abilities[ability], true, ability);

	await assert.rejects(
		revokeApiToken(admin, read.summary.id),
		/找不到这个令牌/,
	);
	await revokeApiToken(user, read.summary.id);
	await revokeApiToken(user, read.summary.id);
	assert.equal(await authenticateApiToken(read.token), null);
	assert.equal((await listApiTokens(user))[0]?.status, "revoked");
	assert.deepEqual(
		(await auditRows(user, "revoke-token")).map((r) => r.text),
		[`${read.summary.prefix}（仅查看）`],
	);

	const expiring = await createApiToken(user, {
		name: "即将过期",
		scope: "operate",
		expiresInDays: 90,
	});
	assert.ok(await authenticateApiToken(expiring.token));
	await pool.query(
		"update api_token set expires_at=now()-interval '1 second' where id=$1",
		[expiring.summary.id],
	);
	assert.equal(await authenticateApiToken(expiring.token), null);
	assert.equal(
		(await listApiTokens(user)).find((t) => t.id === expiring.summary.id)
			?.status,
		"expired",
	);

	const issued = [];
	for (let i = 0; i < 10; i++)
		issued.push(
			await createApiToken(user, {
				name: `令牌${i}`,
				scope: "read",
				expiresInDays: 30,
			}),
		);
	await assert.rejects(
		createApiToken(user, {
			name: "第十一个",
			scope: "read",
			expiresInDays: 30,
		}),
		/最多同时保留 10 个有效令牌/,
	);

	await setUserDisabled(admin, user, true);
	const { rows: live } = await pool.query(
		"select id from api_token where user_id=$1 and revoked_at is null",
		[user],
	);
	assert.deepEqual(live, []);
	assert.equal(await authenticateApiToken(issued[0]?.token ?? ""), null);
	await assert.rejects(
		createApiToken(user, { name: "停用后", scope: "read", expiresInDays: 30 }),
		/账号不可用/,
	);
	await setUserDisabled(admin, user, false);
	assert.equal(await authenticateApiToken(issued[0]?.token ?? ""), null);
	const fresh = await createApiToken(user, {
		name: "恢复后重新签发",
		scope: "read",
		expiresInDays: 30,
	});
	assert.ok(await authenticateApiToken(fresh.token));
	await pool.query("update auth_user set banned=true where id=$1", [user]);
	assert.equal(await authenticateApiToken(fresh.token), null);
});

test("预检与执行：保护期确认、在职员工不登记联系、清单原语、跟进人四种调整与逐项回执", async () => {
	const admin = await account("ops-admin", [ORG]);
	const opA = await account("ops-a", [ORG]);
	const opB = await account("ops-b", [ORG]);
	const coe = await account("ops-coe", [ORG]);
	const techOp = await account("ops-tech", [TECH_ORG]);
	await pool.query(
		"update auth_user set role='admin', name='管理员' where id=$1",
		[admin],
	);
	await pool.query("update auth_user set name='顾问甲' where id=$1", [opA]);
	await pool.query("update auth_user set name='顾问乙' where id=$1", [opB]);
	await pool.query(
		"update auth_user set external_pool_access='none' where id=$1",
		[coe],
	);
	await seed([
		{
			personId: "OPS-EMP-T",
			name: "研发员工",
			org: TECH_ORG,
			segments: [{ title: "合成工程师", months: 12 }],
		},
		{
			personId: "OPS-EMP-S",
			name: "销售员工",
			org: SALES_ORG,
			segments: [{ title: "合成销售", months: 12 }],
		},
	]);
	for (const [personId, name] of [
		["OPS-X1", "外部甲"],
		["OPS-X2", "外部乙"],
		["OPS-X3", "外部丙"],
	] as const)
		await addExternalCandidate({
			personId,
			name,
			range: PUBLIC_RANGE,
			addedBy: opA,
		});
	const A = await sessionOf(opA);
	const B = await sessionOf(opB);
	const ADMIN = await sessionOf(admin);
	const COE = await sessionOf(coe);
	const TECH = await sessionOf(techOp);
	const touch = {
		touched: "2026-12-01",
		intent: "开放可聊" as const,
		notes: "合成沟通",
	};

	const first = await planCommands(A, "ui", [
		{ kind: "record_touch", personId: "OPS-X1", touch },
	]);
	assert.equal(first[0]?.status, "ready");
	assert.deepEqual(
		first[0]?.diff.find((d) => d.field === "跟进人"),
		{ field: "跟进人", before: null, after: "顾问甲" },
	);
	const done = await commitCommands(A, "ui", [
		{ kind: "record_touch", personId: "OPS-X1", touch },
	]);
	assert.deepEqual(
		[done.applied, done.failed, done.receipts[0]?.status],
		[1, 0, "applied"],
	);
	assert.deepEqual(await auditRows(opA, "workspace-op"), [
		{ text: "登记联系 1 人", person_ids: ["OPS-X1"], account_id: null },
	]);

	const direct: WorkspaceOp = {
		kind: "record_touch",
		personId: "OPS-X1",
		touch,
		takeover: "direct",
	};
	const held = await planCommands(B, "ui", [direct]);
	assert.equal(held[0]?.status, "needs_confirm");
	assert.match(held[0]?.warning ?? "", /顾问甲 正处于近期跟进保护期/);
	const refused = await commit(B, "ui", [direct]);
	assert.ok(refused.status === "needs_confirm");
	assert.deepEqual(refused.plan.items, held);
	assert.deepEqual(await auditRows(opB, "workspace-op"), []);
	assert.equal(
		(
			await commitCommands(B, "ui", [direct], {
				expectedDigest: refused.plan.digest,
			})
		).applied,
		1,
	);
	const owner = async (personId: string) =>
		(
			await pool.query<{ owner_id: string }>(
				"select owner_id from person_owner where person_id=$1",
				[personId],
			)
		).rows[0]?.owner_id ?? null;
	assert.equal(await owner("OPS-X1"), opB);

	const employee = await planCommands(A, "ui", [
		{ kind: "record_touch", personId: "OPS-EMP-T", touch },
	]);
	assert.deepEqual(
		[employee[0]?.status, employee[0]?.reason],
		["blocked", "在职员工不登记联系"],
	);
	assert.equal(
		(
			await commitCommands(A, "ui", [
				{ kind: "record_touch", personId: "OPS-EMP-T", touch },
			])
		).failed,
		1,
	);

	const {
		rows: [mine],
	} = await pool.query<{ id: number }>(
		"select id from person_touch where author_id=$1 order by id desc limit 1",
		[opB],
	);
	assert.ok(mine);
	const revise: WorkspaceOp = {
		kind: "revise_touch",
		touchId: mine.id,
		touch: { ...touch, intent: "积极看机会" },
	};
	const revised = await planCommands(B, "ui", [revise]);
	assert.equal(revised[0]?.status, "ready");
	assert.deepEqual(revised[0]?.diff, [
		{ field: "求职意向", before: "开放可聊", after: "积极看机会" },
	]);
	assert.equal((await planCommands(A, "ui", [revise]))[0]?.status, "blocked");
	assert.equal((await commitCommands(B, "ui", [revise])).applied, 1);

	const created = await commitCommands(A, "ui", [
		{
			kind: "create_list",
			name: "合成共享寻访",
			brief: "",
			visibility: "org",
			orgPath: ORG,
			members: [
				{ personId: "OPS-X2", stage: "跟进中", note: "合成备注" },
				{ personId: "OPS-EMP-T" },
				{ personId: "OPS-MISSING" },
			],
		},
	]);
	const list = created.receipts[0]?.listId;
	assert.ok(list);
	assert.match(
		created.receipts[0]?.message ?? "",
		/加入 2 人，1 人不在查看范围内/,
	);
	const members = async () =>
		(
			await pool.query<{
				person_id: string;
				stage: string;
				note: string;
				updated_by: string | null;
			}>(
				"select person_id,stage,note,updated_by from sourcing_list_member where list_id=$1 order by person_id",
				[list],
			)
		).rows;
	assert.deepEqual(await members(), [
		{ person_id: "OPS-EMP-T", stage: "待评估", note: "", updated_by: null },
		{ person_id: "OPS-X2", stage: "跟进中", note: "合成备注", updated_by: opA },
	]);

	const join: WorkspaceOp = {
		kind: "list_upsert_member",
		listId: list,
		personId: "OPS-X1",
		stage: "已推荐",
	};
	const joining = await planCommands(B, "ui", [join]);
	assert.equal(joining[0]?.status, "ready");
	assert.deepEqual(
		joining[0]?.diff.map((d) => d.field),
		["清单成员", "阶段"],
	);
	assert.equal(
		(await commitCommands(B, "ui", [join])).receipts[0]?.message,
		"已加入清单",
	);
	const note: WorkspaceOp = {
		kind: "list_upsert_member",
		listId: list,
		personId: "OPS-X1",
		note: "二面后再约",
	};
	assert.deepEqual((await planCommands(A, "ui", [note]))[0]?.diff, [
		{ field: "清单备注", before: null, after: "二面后再约" },
	]);
	assert.equal(
		(await commitCommands(A, "ui", [note])).receipts[0]?.message,
		"已更新清单成员",
	);
	assert.deepEqual(
		(await members()).find((m) => m.person_id === "OPS-X1"),
		{
			person_id: "OPS-X1",
			stage: "已推荐",
			note: "二面后再约",
			updated_by: opA,
		},
	);

	const remove: WorkspaceOp = {
		kind: "list_remove_member",
		listId: list,
		personId: "OPS-X1",
	};
	assert.deepEqual(
		(await planCommands(B, "ui", [remove])).map((i) => [i.status, i.reason]),
		[["blocked", "仅清单创建人或管理员可移出成员"]],
	);
	assert.equal((await commitCommands(B, "ui", [remove])).failed, 1);
	assert.equal((await planCommands(ADMIN, "ui", [remove]))[0]?.status, "ready");
	assert.equal((await commitCommands(ADMIN, "ui", [remove])).applied, 1);
	assert.equal(
		(await planCommands(ADMIN, "ui", [remove]))[0]?.reason,
		"这位人员不在清单中",
	);

	assert.equal(
		(
			await planCommands(TECH, "ui", [
				{ kind: "list_add_people", listId: list, people: ["OPS-EMP-S"] },
			])
		)[0]?.reason,
		"找不到这份清单",
	);

	const claimHeld = await planCommands(A, "ui", [
		{ kind: "set_owner", mutation: { action: "claim", personId: "OPS-X1" } },
	]);
	assert.equal(claimHeld[0]?.status, "needs_confirm");
	assert.deepEqual(
		(
			await planCommands(A, "ui", [
				{
					kind: "set_owner",
					mutation: { action: "transfer", personId: "OPS-X1", toUserId: opA },
				},
			])
		).map((i) => [i.status, i.reason]),
		[["blocked", "仅当前跟进人或管理员可以转交跟进"]],
	);
	const transfer: WorkspaceOp = {
		kind: "set_owner",
		mutation: { action: "transfer", personId: "OPS-X1", toUserId: opA },
	};
	assert.deepEqual((await planCommands(B, "ui", [transfer]))[0]?.diff, [
		{ field: "跟进人", before: "顾问乙", after: "顾问甲" },
	]);
	assert.equal((await commitCommands(B, "ui", [transfer])).applied, 1);
	assert.equal(await owner("OPS-X1"), opA);
	const release: WorkspaceOp = {
		kind: "set_owner",
		mutation: { action: "release", personId: "OPS-X1" },
	};
	assert.equal((await planCommands(B, "ui", [release]))[0]?.status, "blocked");
	assert.equal((await commitCommands(A, "ui", [release])).applied, 1);
	assert.equal(await owner("OPS-X1"), null);

	await commitCommands(B, "ui", [
		{ kind: "record_touch", personId: "OPS-X3", touch },
	]);
	const assign: WorkspaceOp = {
		kind: "set_owner",
		mutation: {
			action: "assign",
			people: ["OPS-X1", "OPS-X2", "OPS-X3", "OPS-EMP-T"],
			toUserId: opA,
		},
	};
	const assigning = await planCommands(A, "ui", [assign]);
	assert.equal(assigning[0]?.status, "ready");
	assert.deepEqual(assigning[0]?.diff, [
		{ field: "跟进人", before: "2 人", after: "顾问甲" },
	]);
	assert.match(
		assigning[0]?.warning ?? "",
		/1 人找不到或不能分配，1 人在他人跟进保护期内/,
	);
	const assigned = await commitCommands(A, "ui", [assign]);
	assert.match(assigned.receipts[0]?.message ?? "", /调整 2 人，跳过 2 人/);
	assert.equal(await owner("OPS-X3"), opB);
	assert.equal(await owner("OPS-X2"), opA);

	const batch = await commitCommands(A, "ui", [
		{ kind: "record_touch", personId: "OPS-X2", touch },
		{ kind: "record_touch", personId: "OPS-EMP-S", touch },
		{ kind: "list_set_status", listId: list, status: "archived" },
		{ kind: "list_add_people", listId: list, people: ["OPS-X2"] },
	]);
	assert.deepEqual(
		batch.receipts.map((r) => r.status),
		["applied", "failed", "applied", "failed"],
	);
	assert.equal(batch.receipts[3]?.message, "请先恢复清单");
	assert.equal(
		(
			await planCommands(B, "ui", [
				{ kind: "list_set_status", listId: list, status: "active" },
			])
		)[0]?.reason,
		"仅清单创建人可以归档或恢复",
	);
	const audits = await auditRows(opA, "workspace-op");
	assert.equal(audits.at(-1)?.text, "登记联系 1 人；归档或恢复清单 1 项");
	assert.deepEqual(audits.at(-1)?.person_ids, ["OPS-X2"]);

	const coeTouch = await planCommands(COE, "ui", [
		{ kind: "record_touch", personId: "OPS-X1", touch },
		{
			kind: "set_owner",
			mutation: { action: "claim", personId: "OPS-X1" },
		},
	]);
	assert.deepEqual(
		coeTouch.map((i) => i.reason),
		["需要外部人才库维护权限", "需要外部人才库维护权限"],
	);
	assert.equal(
		(
			await commitCommands(COE, "ui", [
				{ kind: "record_touch", personId: "OPS-X1", touch },
			])
		).receipts[0]?.message,
		"需要外部人才库维护权限",
	);
	const coeList = await commitCommands(COE, "ui", [
		{
			kind: "create_list",
			name: "内部继任",
			brief: "",
			members: [
				{ personId: "OPS-EMP-T", stage: "跟进中" },
				{ personId: "OPS-X1" },
			],
		},
	]);
	assert.match(
		coeList.receipts[0]?.message ?? "",
		/加入 1 人，1 人不在查看范围内/,
	);
	const coeAudits = await auditRows(coe, "workspace-op");
	assert.deepEqual(coeAudits.at(-1)?.person_ids, ["OPS-EMP-T"]);

	const coeListId = coeList.receipts[0]?.listId;
	assert.ok(coeListId);
	const noopUpsert = await commitCommands(COE, "ui", [
		{ kind: "list_upsert_member", listId: coeListId, personId: "OPS-EMP-T" },
	]);
	assert.equal(noopUpsert.skipped, 1);
	assert.equal(noopUpsert.applied, 0);
	assert.equal(noopUpsert.receipts[0]?.message, "已在清单中，没有变化");

	const updatePreview = await planCommands(COE, "ui", [
		{
			kind: "list_update",
			listId: coeListId,
			name: "内部继任 · 研发",
			brief: "重点盘点后端骨干",
			visibility: "org",
			orgPath: TECH_ORG,
		},
		{ kind: "list_update", listId: coeListId },
	]);
	assert.deepEqual(
		updatePreview.map((i) => [i.status, i.warning]),
		[
			["ready", undefined],
			["ready", "清单信息没有变化"],
		],
	);
	assert.deepEqual(
		updatePreview[0]?.diff.map((d) => [d.field, d.before, d.after]),
		[
			["名称", "内部继任", "内部继任 · 研发"],
			["说明", null, "重点盘点后端骨干"],
			["可见范围", "仅自己可见", "研发部 内共享"],
		],
	);
	const nonOwnerUpdate = await planCommands(A, "ui", [
		{ kind: "list_update", listId: coeListId, name: "无权改名" },
	]);
	assert.equal(nonOwnerUpdate[0]?.status, "blocked");
	const updatedList = await commitCommands(COE, "ui", [
		{
			kind: "list_update",
			listId: coeListId,
			name: "内部继任 · 研发",
			brief: "重点盘点后端骨干",
			visibility: "org",
			orgPath: TECH_ORG,
		},
		{ kind: "list_update", listId: coeListId },
	]);
	assert.deepEqual(
		updatedList.receipts.map((r) => r.status),
		["applied", "skipped"],
	);
	const {
		rows: [patched],
	} = await pool.query<{
		name: string;
		brief: string;
		visibility: string;
		org_path: string | null;
	}>("select name,brief,visibility,org_path from sourcing_list where id=$1", [
		coeListId,
	]);
	assert.deepEqual(patched, {
		name: "内部继任 · 研发",
		brief: "重点盘点后端骨干",
		visibility: "org",
		org_path: TECH_ORG,
	});

	const salesOp = await account("ops_sales", [SALES_ORG]);
	await addExternalCandidate({
		personId: "OPS-X-TECH",
		name: "研发密保候选人",
		range: { visibility: "org", orgPath: TECH_ORG },
		addedBy: opA,
	});
	await commitCommands(A, "ui", [
		{
			kind: "set_owner",
			mutation: { action: "claim", personId: "OPS-X-TECH" },
		},
	]);
	const crossOrgPreview = await planCommands(A, "ui", [
		{
			kind: "set_owner",
			mutation: {
				action: "transfer",
				personId: "OPS-X-TECH",
				toUserId: salesOp,
			},
		},
		{
			kind: "set_owner",
			mutation: {
				action: "assign",
				people: ["OPS-X-TECH", "OPS-X2"],
				toUserId: salesOp,
			},
		},
	]);
	assert.deepEqual(
		crossOrgPreview.map((i) => [i.status, i.reason ?? i.warning]),
		[
			["blocked", "目标账号无权查看该候选人"],
			["ready", "1 人对方无权查看，会跳过"],
		],
	);
	const crossAssign = await commitCommands(A, "ui", [
		{
			kind: "set_owner",
			mutation: {
				action: "assign",
				people: ["OPS-X-TECH", "OPS-X2"],
				toUserId: salesOp,
			},
		},
	]);
	assert.equal(crossAssign.applied, 1);
	const aAudits = await auditRows(opA, "workspace-op");
	assert.deepEqual(aAudits.at(-1)?.person_ids, ["OPS-X2"]);

	const techList = await planCommands(TECH, "ui", [
		{
			kind: "create_list",
			name: "研发储备",
			brief: "",
			members: [{ personId: "OPS-EMP-T" }, { personId: "OPS-EMP-S" }],
		},
		{
			kind: "create_list",
			name: "越权共享",
			brief: "",
			visibility: "org",
			orgPath: SALES_ORG,
		},
		{
			kind: "list_update",
			listId: coeListId,
			orgPath: TECH_ORG,
		},
	]);
	assert.deepEqual(
		techList.map((i) => [i.status, i.warning ?? i.reason]),
		[
			["ready", "1 人找不到或不在你的查看范围内，不会加入"],
			["blocked", "请选择权限范围内的组织"],
			["blocked", "仅清单创建人可以修改清单信息"],
		],
	);
	assert.equal(
		(
			await planCommands(COE, "ui", [
				{ kind: "list_update", listId: coeListId, orgPath: TECH_ORG },
			])
		)[0]?.reason,
		"私有清单不能指定共享组织",
	);
	// 同一个人出现在同一批的多个操作里，审计 person_ids 去重且均成功回执。
	const dupBatch = await commitCommands(A, "ui", [
		{ kind: "record_touch", personId: "OPS-X2", touch },
		{
			kind: "list_upsert_member",
			listId: coeListId,
			personId: "OPS-X2",
			stage: "已推荐",
		},
	]);
	assert.deepEqual([dupBatch.applied, dupBatch.failed], [2, 0]);
	assert.deepEqual((await auditRows(opA, "workspace-op")).at(-1)?.person_ids, [
		"OPS-X2",
	]);

	const issued = await createApiToken(opA, {
		name: "只读助手",
		scope: "read",
		expiresInDays: 30,
	});
	const readOnly = await authenticateApiToken(issued.token);
	assert.ok(readOnly);
	const viewsBefore = (await auditRows(opA, "view")).length;
	assert.deepEqual(
		(
			await planCommands(readOnly, "mcp", [
				{ kind: "record_touch", personId: "OPS-X2", touch },
			])
		).map((i) => [i.target, i.reason]),
		[["登记联系", "当前令牌只能查看，不能修改数据"]],
	);
	assert.equal(
		(await auditRows(opA, "view")).length,
		viewsBefore,
		"权限这一关就拦下的预检没有读任何人，不记访问",
	);
	assert.deepEqual(
		(
			await commitCommands(readOnly, "mcp", [
				{ kind: "record_touch", personId: "OPS-X2", touch },
			])
		).receipts.map((r) => [r.status, r.message]),
		[["failed", "当前令牌只能查看，不能修改数据"]],
	);
	await assert.rejects(planCommands(A, "ui", []));
	await assert.rejects(
		planCommands(
			A,
			"ui",
			Array.from({ length: 51 }, () => ({
				kind: "record_touch",
				personId: "OPS-X2",
				touch,
			})),
		),
	);
});

test("预检按顺序试做后整体撤回；摘要对得上才算确认，数据变了整批不执行", async () => {
	const opA = await account("seq-a", [ORG]);
	const opB = await account("seq-b", [ORG]);
	await pool.query("update auth_user set name='顺序甲' where id=$1", [opA]);
	await pool.query("update auth_user set name='顺序乙' where id=$1", [opB]);
	for (const personId of ["SEQ-X1", "SEQ-X2"])
		await addExternalCandidate({
			personId,
			name: `顺序候选${personId.at(-1)}`,
			range: PUBLIC_RANGE,
			addedBy: opA,
		});
	const A = await sessionOf(opA);
	const B = await sessionOf(opB);
	const touch = { touched: "2026-12-10", notes: "合成沟通" };
	const created = await commitCommands(A, "ui", [
		{ kind: "create_list", name: "顺序清单", brief: "" },
	]);
	const listId = created.receipts[0]?.listId;
	assert.ok(listId);
	const members = async () =>
		(
			await pool.query("select from sourcing_list_member where list_id=$1", [
				listId,
			])
		).rowCount;

	const alone = await planCommands(A, "ui", [
		{ kind: "list_remove_member", listId, personId: "SEQ-X2" },
	]);
	assert.equal(alone[0]?.status, "blocked", "人不在清单里时移不出");
	const inOrder: WorkspaceOp[] = [
		{ kind: "list_upsert_member", listId, personId: "SEQ-X2" },
		{ kind: "list_remove_member", listId, personId: "SEQ-X2" },
	];
	const sequenced = await plan(A, "ui", inOrder);
	assert.deepEqual(
		sequenced.items.map((i) => i.status),
		["ready", "ready"],
		"后一项看得到前一项试做的结果",
	);
	assert.equal(await members(), 0, "预检结束后什么都没留下");
	assert.equal((await plan(A, "ui", inOrder)).digest, sequenced.digest);
	assert.notEqual(
		(await plan(A, "ui", [...inOrder].reverse())).digest,
		sequenced.digest,
	);

	await commitCommands(B, "ui", [
		{ kind: "record_touch", personId: "SEQ-X1", touch },
	]);
	const takeover: WorkspaceOp[] = [
		{ kind: "record_touch", personId: "SEQ-X1", touch, takeover: "direct" },
		{ kind: "list_upsert_member", listId, personId: "SEQ-X1" },
	];
	const ownerOf = async () =>
		(
			await pool.query<{ owner_id: string }>(
				"select owner_id from person_owner where person_id='SEQ-X1'",
			)
		).rows[0]?.owner_id;
	const touches = async () =>
		(await pool.query("select from person_touch where person_id='SEQ-X1'"))
			.rowCount;
	const previewed = await plan(A, "mcp", takeover);
	assert.deepEqual(
		previewed.items.map((i) => i.status),
		["needs_confirm", "ready"],
	);
	const before = (await touches()) ?? 0;
	const unconfirmed = await commit(A, "mcp", takeover);
	assert.deepEqual(unconfirmed, { status: "needs_confirm", plan: previewed });
	assert.deepEqual(
		[await touches(), await ownerOf(), await members()],
		[before, opB, 0],
		"有一项没确认，整批都不执行",
	);
	const confirmed = await commitCommands(A, "mcp", takeover, {
		expectedDigest: previewed.digest,
	});
	assert.equal(confirmed.applied, 2, "带上那次预检的摘要就是确认了接管");
	assert.deepEqual(
		[await touches(), await ownerOf(), await members()],
		[before + 1, opA, 1],
	);

	const retry = takeover.slice(0, 1);

	const back = await plan(B, "mcp", retry);
	assert.equal(back.items[0]?.status, "needs_confirm");
	await commitCommands(A, "ui", [
		{
			kind: "set_owner",
			mutation: { action: "release", personId: "SEQ-X1" },
		},
	]);
	const drifted = await commit(B, "mcp", retry, {
		expectedDigest: back.digest,
	});
	assert.deepEqual(drifted, {
		status: "drifted",
		plan: await plan(B, "mcp", retry),
	});
	assert.deepEqual(
		[await touches(), await ownerOf()],
		[before + 1, undefined],
		"预检之后情况变了，整批都不执行",
	);
});

test("只执行一遍：核对过的那一遍就是留下的那一遍，行锁一直拿到提交", async () => {
	const opA = await account("once-a", [ORG]);
	const opB = await account("once-b", [ORG]);
	for (const [id, name] of [
		[opA, "单趟甲"],
		[opB, "单趟乙"],
	])
		await pool.query("update auth_user set name=$2 where id=$1", [id, name]);
	await addExternalCandidate({
		personId: "ONCE-X1",
		name: "单趟候选",
		range: PUBLIC_RANGE,
		addedBy: opA,
	});
	const A = await sessionOf(opA);
	const B = await sessionOf(opB);
	const touch = { touched: "2026-12-10", notes: "合成沟通" };
	const claim: WorkspaceOp = {
		kind: "set_owner",
		mutation: { action: "claim", personId: "ONCE-X1" },
	};
	const free = await plan(A, "ui", [claim]);
	assert.equal(free.items[0]?.status, "ready");

	// 两个人拿着「无人跟进」的同一份情况同时认领：先拿到行锁的成交，后到的看到变化，整批不执行。
	const theirs = await plan(B, "ui", [claim]);
	const raced = await Promise.all([
		commit(A, "ui", [claim], { expectedDigest: free.digest }),
		commit(B, "ui", [claim], { expectedDigest: theirs.digest }),
	]);
	assert.deepEqual(raced.map((r) => r.status).sort(), ["committed", "drifted"]);
	const [winner, loser] =
		raced[0]?.status === "committed" ? [opA, B] : [opB, A];
	const ownerOf = async () =>
		(
			await pool.query<{ owner_id: string }>(
				"select owner_id from person_owner where person_id='ONCE-X1'",
			)
		).rows[0]?.owner_id;
	assert.equal(await ownerOf(), winner);

	// 页面单条提交走同一套：不带指纹时该确认就停下，带上指纹才接手。
	const record = {
		kind: "record_touch" as const,
		personId: "ONCE-X1",
		touch,
		takeover: "direct" as const,
	};
	const audits = async () => (await auditRows(loser.id, "workspace-op")).length;
	const asked = await submitCommand(loser, "ui", record);
	assert.ok(asked.needsConfirm);
	assert.match(asked.reason, /正处于近期跟进保护期/);
	assert.deepEqual([await ownerOf(), await audits()], [winner, 0]);
	const stale = await submitCommand(loser, "ui", record, "0".repeat(64));
	assert.ok(stale.needsConfirm);
	assert.equal(stale.digest, asked.digest);
	const done = await submitCommand(loser, "ui", record, asked.digest);
	assert.equal(done.needsConfirm, false);
	assert.deepEqual([await ownerOf(), await audits()], [loser.id, 1]);
	const plain = await submitCommand(loser, "ui", {
		kind: "record_touch",
		personId: "ONCE-X1",
		touch,
	});
	assert.equal(plain.needsConfirm, false, "不需要确认的一次就提交");
});

test("修改跟进仅展示并更新指定内容，合并最新记录后校验，追加备注不回显原文", async () => {
	const user = await account("revise-day", [ORG]);
	const personId = "SYNTH-REVISE";
	await addExternalCandidate({
		personId,
		name: "合成跟进",
		range: PUBLIC_RANGE,
		addedBy: user,
	});
	const actor = await sessionOf(user);
	const touch = {
		touched: "2026-01-10",
		intent: "流程中" as const,
		nextFollowUp: "2026-01-20",
		notes: "合成纪要 synthetic-only@example.invalid",
	};
	const record: WorkspaceOp = { kind: "record_touch", personId, touch };
	await runCommand(actor, "ui", record);
	const current = async () => {
		const {
			rows: [item],
		} = await pool.query<{
			id: number;
			touched: string;
			intent: string | null;
			nextFollowUp: string;
			notes: string;
		}>(
			`select id,touched_at::text as touched,intent,next_follow_up_at::text as "nextFollowUp",notes
			 from person_touch where person_id=$1 order by id limit 1`,
			[personId],
		);
		assert.ok(item);
		return item;
	};
	const { id } = await current();
	const edit = { kind: "revise_touch" as const, touchId: id };
	const date = { ...edit, touch: { nextFollowUp: "2026-01-30" } };
	const preview = await plan(actor, "copilot", [date]);
	assert.deepEqual(preview.items[0]?.diff, [
		{
			field: "下次跟进",
			before: touch.nextFollowUp,
			after: date.touch.nextFollowUp,
		},
	]);
	assert.doesNotMatch(JSON.stringify(preview), /example\.invalid/);
	const notes = `${touch.notes}\n用户刚补充的内容`;
	await runCommand(actor, "ui", { ...edit, touch: { notes } });
	const done = await commitCommands(actor, "ui", [date], {
		expectedDigest: preview.digest,
		via: "copilot",
	});
	assert.equal(done.applied, 1);
	assert.deepEqual(await current(), { id, ...touch, ...date.touch, notes });

	const invalid = await planCommands(actor, "copilot", [
		{ ...edit, touch: { nextFollowUp: "2025-12-31" } },
		{ ...edit, touch: { appendNotes: "长".repeat(2000) } },
	]);
	assert.match(invalid[0]?.reason ?? "", /早于联系日期/);
	assert.match(invalid[1]?.reason ?? "", /不能超过 2000/);
	await assert.rejects(
		plan(actor, "copilot", [{ ...edit, touch: { notes: "" } }]),
	);

	const append = {
		...edit,
		touch: { intent: null, appendNotes: "约好下周沟通" },
	};
	const updated = await plan(actor, "copilot", [append]);
	assert.deepEqual(updated.items[0]?.diff, [
		{ field: "求职意向", before: touch.intent, after: null },
		{ field: "追加备注", before: null, after: append.touch.appendNotes },
	]);
	await commitCommands(actor, "ui", [append], {
		expectedDigest: updated.digest,
		via: "copilot",
	});
	assert.deepEqual(await current(), {
		id,
		...touch,
		...date.touch,
		intent: null,
		notes: [notes, append.touch.appendNotes].join("\n"),
	});

	const sameDay = await plan(actor, "copilot", [record]);
	assert.match(sameDay.items[0]?.warning ?? "", /同一天/);
	assert.equal(sameDay.items[0]?.status, "ready");
	const again = await commitCommands(actor, "ui", [record], {
		expectedDigest: sameDay.digest,
	});
	assert.equal(again.applied, 1, "同一天可以登记另一次沟通");
});

test("两批操作点到同样的人和清单、次序相反：都做完，不互等", async () => {
	const user = await account("cross-a", [ORG]);
	for (const personId of ["CROSS-X1", "CROSS-X2"])
		await addExternalCandidate({
			personId,
			name: `交叉候选${personId.at(-1)}`,
			range: PUBLIC_RANGE,
			addedBy: user,
		});
	const actor = await sessionOf(user);
	const made = await commitCommands(actor, "ui", [
		{ kind: "create_list", name: "交叉一" },
		{ kind: "create_list", name: "交叉二" },
	]);
	const [first, second] = made.receipts.map((r) => r.listId);
	assert.ok(first && second);
	const ops = (round: number): WorkspaceOp[] => [
		...["CROSS-X1", "CROSS-X2"].map(
			(personId): WorkspaceOp => ({
				kind: "record_touch",
				personId,
				touch: { touched: "2026-12-10", notes: `第 ${round} 次` },
			}),
		),
		...[first, second].map(
			(listId): WorkspaceOp => ({
				kind: "list_update",
				listId,
				brief: `第 ${round} 次`,
			}),
		),
	];
	const done = await Promise.all(
		Array.from({ length: 8 }, (_, round) =>
			commitCommands(
				actor,
				"ui",
				round % 2 ? ops(round).reverse() : ops(round),
			),
		),
	);
	assert.deepEqual(
		done.map((r) => r.applied),
		done.map(() => 4),
	);
	const samples = async () =>
		(
			await pool.query<{ id: number; notes: string }>(
				"select id,notes from person_touch where author_id=$1 order by id limit 2",
				[user],
			)
		).rows;
	const rows = await samples();
	assert.equal(rows.length, 2);
	const additions = ["甲", "乙", "丙", "丁"];
	await Promise.all(
		additions.map(async (appendNotes, i) => {
			const edits = rows.map(({ id }) => ({
				kind: "revise_touch",
				touchId: id,
				touch: { appendNotes },
			}));
			const result = await commitCommands(
				actor,
				"ui",
				i % 2 ? edits : edits.reverse(),
			);
			assert.equal(result.applied, 2);
		}),
	);
	for (const { notes } of await samples())
		assert.deepEqual(
			notes.split("\n").slice(1).sort(),
			[...additions].sort(),
			"并发追加没有相互覆盖",
		);
});

test("同一个幂等键只执行一次；审计与业务写入同生共死；页面单条操作同样留痕", async () => {
	const opA = await account("idem-a", [ORG]);
	const opB = await account("idem-b", [ORG]);
	const A = await sessionOf(opA);
	const B = await sessionOf(opB);
	const lists = async (owner: string) =>
		(
			await pool.query<{ name: string }>(
				"select name from sourcing_list where owner_id=$1 order by name",
				[owner],
			)
		).rows.map((r) => r.name);
	const ops: WorkspaceOp[] = [
		{ kind: "create_list", name: "幂等清单", brief: "" },
	];
	const [first, second] = await Promise.all([
		commitCommands(A, "ui", ops, { idempotencyKey: "synthetic-key" }),
		commitCommands(A, "ui", ops, { idempotencyKey: "synthetic-key" }),
	]);
	assert.deepEqual(second, first, "重复提交拿到第一次的回执");
	assert.deepEqual(await lists(opA), ["幂等清单"]);
	assert.equal((await auditRows(opA, "workspace-op")).length, 1);
	await assert.rejects(
		commitCommands(B, "ui", ops, { idempotencyKey: "synthetic-key" }),
		/幂等键已用于不同的操作/,
	);
	await assert.rejects(
		commitCommands(
			A,
			"ui",
			[{ kind: "create_list", name: "另一份清单", brief: "" }],
			{ idempotencyKey: "synthetic-key" },
		),
		/幂等键已用于不同的操作/,
	);
	// 升级前留下的回执没有记操作，同一个键照旧认。
	await pool.query(
		"update operation_commit set ops_hash='' where idempotency_key='synthetic-key'",
	);
	assert.deepEqual(
		await commitCommands(A, "ui", ops, { idempotencyKey: "synthetic-key" }),
		first,
	);
	assert.deepEqual(await lists(opA), ["幂等清单"]);
	assert.deepEqual(await lists(opB), []);

	// 审计行引用一个不存在的令牌写不进去：业务改动跟着整批回滚。
	const forged = actorOf(
		{
			id: opB,
			name: opB,
			username: opB,
			role: null,
			poolAccess: "operate",
		},
		{
			kind: "token",
			tokenId: "missing-token",
			prefix: "ts_missing",
			scope: "operate",
		},
	);
	await assert.rejects(commitCommands(forged, "mcp", ops));
	assert.deepEqual(await lists(opB), []);

	const made = await runCommand(B, "ui", {
		kind: "create_list",
		name: "单条清单",
		brief: "",
	});
	assert.ok(made);
	assert.deepEqual(await lists(opB), ["单条清单"]);
	const { rows } = await listAudit("idem-b", 1);
	assert.deepEqual(
		rows.map((r) => [r.action, r.text, r.channel, r.tokenPrefix]),
		[["workspace-op", "新建清单「单条清单」", "ui", null]],
	);
});

test("停用账号或收回维护权限时放开名下的跟进，不留没人能接的保护期", async () => {
	const admin = await account("release_admin", [ORG]);
	await pool.query("update auth_user set role='admin' where id=$1", [admin]);
	const owned = async (owner: string) =>
		(
			await pool.query<{ person_id: string }>(
				"select person_id from person_owner where owner_id=$1 order by person_id",
				[owner],
			)
		).rows.map((r) => r.person_id);
	for (const [user, personId, change] of [
		[
			"release_off",
			"REL-X1",
			(username: string) => setUserDisabled(admin, username, true),
		],
		[
			"release_read",
			"REL-X2",
			(username: string) => setUserScope(admin, username, [ORG], "read"),
		],
	] as const) {
		await account(user, [ORG]);
		await addExternalCandidate({
			personId,
			name: `放开候选${personId.at(-1)}`,
			range: PUBLIC_RANGE,
			addedBy: user,
		});
		await commitCommands(await sessionOf(user), "ui", [
			{
				kind: "record_touch",
				personId,
				touch: { touched: "2026-12-10", notes: "合成沟通" },
			},
		]);
		assert.deepEqual(await owned(user), [personId]);
		await change(user);
		assert.deepEqual(await owned(user), []);
	}
});
