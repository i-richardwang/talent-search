import "@tanstack/react-start/server-only";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import type { PoolClient } from "pg";
import { withDeployment } from "#/platform/runtime/deployment";
import { demoTarget } from "./env";
import { resumePdfs } from "./pdf";
import {
	type AccountKey,
	accounts,
	auditView,
	DEMO_PASSWORD,
} from "./scenarios";

const REVIEW_LOG = "合成演示词表已就绪";
const DEMO_LOCK = "talent-search/demo-seed";
type Target = ReturnType<typeof demoTarget>;

function requiredId(ids: ReadonlyMap<string, string>, key: string) {
	const id = ids.get(key);
	if (!id) throw new Error(`未找到剧本对象 ${key}`);
	return id;
}

async function checkConnection(c: PoolClient, target: Target) {
	const { rows } = await c.query<{ database: string; schemas: string[] }>(
		"select current_database() as database,current_schemas(false)::text[] as schemas",
	);
	const row = rows[0];
	if (
		row?.database !== target.database ||
		row.schemas.length !== 1 ||
		row.schemas[0] !== target.schema
	)
		throw new Error("演示数据库连接与已验证的数据库或 schema 不一致");
}

function dateAt(now: Date, offset: number): string {
	const date = new Date(now);
	date.setDate(date.getDate() + offset);
	const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()];
	return day.map((part) => String(part).padStart(2, "0")).join("-");
}

/** 演示数据总按完整工作台灌入，按任一形态启动时同一份库里各模块的数据都在。 */
export function seedDemo(options: {
	pdfMode: "chrome" | "stub";
	reset: boolean;
	allowCurrentSchema?: boolean;
	log?: (message: string) => void;
}) {
	return withDeployment("workbench", () => seedAsWorkbench(options));
}

async function seedAsWorkbench(options: Parameters<typeof seedDemo>[0]) {
	const target = demoTarget(process.env, options.allowCurrentSchema);
	const filesDir = process.env.TALENT_FILES_DIR?.trim();
	if (!filesDir) throw new Error("演示需要设置独立的 TALENT_FILES_DIR");
	const { pool } = await import("#/platform/db");
	const gate = await pool.connect();
	try {
		await checkConnection(gate, target);
		await gate.query("select pg_advisory_lock(hashtext($1),hashtext($2))", [
			DEMO_LOCK,
			target.schema,
		]);
		return await seed(target, gate, { ...options, filesDir });
	} finally {
		// 销毁持有演示锁的连接，失败时也释放会话锁。
		gate.release(true);
	}
}

async function seed(
	target: Target,
	gate: PoolClient,
	{
		reset,
		pdfMode,
		filesDir,
		log,
	}: {
		reset: boolean;
		pdfMode: "chrome" | "stub";
		filesDir: string;
		log?: (message: string) => void;
	},
) {
	if (!reset) {
		const { rows } = await gate.query<{
			complete: boolean;
			populated: boolean;
		}>(
			`select exists(select from task_run t join run_event e on e.run_id = t.run_id
					where t.kind='review' and e.type='log' and e.payload #>> '{}' = $1) as complete,
				(exists(select from person) or exists(select from auth_user)
				 or exists(select from resume_import)) as populated`,
			[REVIEW_LOG],
		);
		if (rows[0]?.complete) return null;
		if (rows[0]?.populated)
			throw new Error(
				"演示库已有数据或上次初始化未完成。请使用 demo:reset 重新灌入演示数据",
			);
	}

	const { withTransaction } = await import("#/platform/db/transaction");
	const { withReadSnapshot } = await import("#/platform/db/snapshot");
	// 第一次读会初始化 RLS 策略，须在任何语料写事务之前完成。
	await withReadSnapshot("all", async () => {});

	if (reset) {
		const schema = await import("#/platform/db/schema");
		const tables = Object.values(schema)
			.filter((value) => is(value, PgTable))
			.map((table) => getTableConfig(table).name);
		await withTransaction(async (c) => {
			await checkConnection(c, target);
			const qualified = tables.map(
				(table) => `only "${target.schema}"."${table}"`,
			);
			await c.query(`truncate table ${qualified.join(", ")} restart identity`);
		});
	}

	const now = new Date();
	const { runTask } = await import("#/agents/corpus/tasks");
	log?.("同步合成员工与公司知识");
	const run = await runTask("sync", {
		wait: true,
		part: "all",
		trigger: "cli",
	});
	if (!run || run.failure)
		throw new Error(`合成样例同步失败：${run?.failure ?? "无运行记录"}`);

	log?.("创建账号");
	const { manageAccount } = await import("#/capabilities/admin/accounts");
	for (const [username, account] of Object.entries(accounts))
		await manageAccount({
			action: "create",
			username,
			...account,
			password: DEMO_PASSWORD,
		});
	const { rows: accountRows } = await gate.query<{
		username: string;
		id: string;
	}>("select username,id from auth_user where username=any($1::text[])", [
		Object.keys(accounts),
	]);
	const users = new Map(accountRows.map(({ username, id }) => [username, id]));
	const userId = (key: AccountKey) => requiredId(users, key);

	log?.("发布合成简历、联系流水与词表");
	const { rows: employees } = await gate.query<{
		person_id: string;
		emp_id: string;
	}>("select person_id,emp_id from employment");
	const people = new Map(
		employees.map(({ emp_id, person_id }) => [emp_id, person_id]),
	);
	const { publishDemoCorpus } = await import("./corpus");
	const { processed, terms } = await publishDemoCorpus(
		userId,
		people,
		resumePdfs(pdfMode, filesDir),
		(offset) => dateAt(now, offset),
	);

	log?.("验证预置搜索并创建个人寻访清单");
	const { seedWorkbench } = await import("./workbench");
	const results = await seedWorkbench(userId, people, now);
	const { UI_ORIGIN } = await import("#/kernel/audit");
	const { recordPeople } = await import("#/platform/audit/audit");
	await recordPeople(gate, {
		action: "view",
		userId: userId(auditView.viewer),
		personIds: [requiredId(people, auditView.person)],
		origin: UI_ORIGIN,
	});
	await gate.query(
		`with made as (
			insert into run(kind,subject_id,status,lease_until,created_at,finished_at) values
				('derive','derive','done',now(),now()-interval '2 minutes',now()-interval '1 minute'),
				('review','review','done',now(),now()-interval '1 minute',now())
			returning id,kind,created_at
		), tasks as (
			insert into task_run(kind,run_id,trigger,processed,started_at)
			select kind,id,'cli',case kind when 'derive' then $1::int end,created_at from made
			returning run_id,kind
		)
		insert into run_event(run_id,seq,type,payload)
		select t.run_id,line.at,'log',to_jsonb(line.text) from tasks t
		cross join lateral unnest(case t.kind when 'derive' then $2::text[] else $3::text[] end)
			with ordinality as line(text,at)`,
		[
			processed,
			[`写入 ${processed} 段合成经历的说法、能力词与推断序列`],
			[REVIEW_LOG, `预置 ${terms} 个词表项`],
		],
	);
	return {
		employees: employees.length,
		candidates: people.size - employees.length,
		results,
	};
}
