import "@tanstack/react-start/server-only";
import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { type Ability, WRITE_ABILITIES } from "#/kernel/auth";
import { DomainError } from "#/kernel/errors";
import { type ModuleId, moduleClosedMessage } from "#/kernel/modules";
import {
	type TrustZone,
	TrustZoneViolation,
	zoneAllows,
} from "#/kernel/trust-zones";
import {
	type AmbiguousDraft,
	COMMAND_LABEL,
	type CommandKind,
	type CommandOp,
	type CommitOutcome,
	type CommitReceipt,
	type CommitResult,
	type DraftUpdate,
	draftClearField,
	draftMemberFields,
	draftTouchFields,
	type OperationPlan,
	type OperationPreviewItem,
	type OpOf,
	proposalKey,
	type Submitted,
	WORKSPACE_OPS_MAX,
	type WorkspaceOp,
	type WorkspaceOpKind,
} from "#/kernel/workspace-ops";
import {
	originOf,
	recordPeople,
	recordSearch,
	recordView,
	recordWorkspaceOp,
} from "#/platform/audit/audit";
import { type Actor, deniedReason } from "#/platform/auth/access";
import { db, pool } from "#/platform/db";
import { asReader } from "#/platform/db/snapshot";
import {
	type Queryable,
	withDryRun,
	withTransaction,
} from "#/platform/db/transaction";
import { moduleEnabled } from "#/platform/runtime/deployment";
import { COMMANDS, QUERIES } from "./catalog";
import { failureMessage } from "./errors";
import { lockFollowing, lockTouches } from "./pool/person-touches";
import type {
	AnyQuery,
	AuditPolicy,
	CapabilityModule,
	Channel,
	MutateCommand,
	Outcome,
	RunContext,
	ToolQuery,
	TypedQuery,
	Written,
} from "./registry";

const READ_ONLY_TOKEN = "当前令牌只能查看，不能修改数据";

type Gate = {
	module: CapabilityModule;
	ability?: Ability;
	channels: readonly Channel[];
	prerequisite?: () => string | null;
};

const CHANNEL_MODULE: Record<Channel, ModuleId | null> = {
	ui: null,
	copilot: "copilot",
	mcp: "mcp",
};

function refusalOf(gate: Gate, actor: Actor, channel: Channel): string | null {
	const entry = CHANNEL_MODULE[channel];
	if (entry && !moduleEnabled(entry)) return moduleClosedMessage(entry);
	if (!gate.channels.includes(channel))
		return "这项操作只能在页面上逐条确认后执行";
	if (gate.module !== "core" && !moduleEnabled(gate.module))
		return moduleClosedMessage(gate.module);
	if (gate.ability && !actor.abilities[gate.ability])
		return actor.auth.kind === "token" &&
			actor.auth.scope === "read" &&
			(WRITE_ABILITIES as readonly Ability[]).includes(gate.ability)
			? READ_ONLY_TOKEN
			: deniedReason(gate.ability);
	return gate.prerequisite?.() ?? null;
}

const resolved = <T>(value: T | ((arg: never) => T), arg: unknown): T =>
	typeof value === "function"
		? (value as (arg: unknown) => T)(arg)
		: (value as T);

type ToolChannel = Exclude<Channel, "ui">;

/** 助手与外部令牌背后都是模型，必须写明结果要进哪个信任区；页面直接给人看，不必写。 */
type ToolContext = RunContext & { zone: TrustZone };
type PageContext = RunContext & { zone?: TrustZone };

function zoneRefusal(query: AnyQuery, zone: TrustZone | undefined) {
	return zone && !zoneAllows(zone, query.privacy)
		? `${query.id} 的结果属于 ${query.privacy} 区，${zone} 区不能使用`
		: null;
}

export function queriesFor(
	actor: Actor,
	channel: ToolChannel,
	{
		queries = QUERIES,
		zone,
	}: { queries?: readonly AnyQuery[]; zone: TrustZone },
): ToolQuery[] {
	return queries.filter(
		(q): q is ToolQuery =>
			q.toolName !== undefined &&
			refusalOf(q, actor, channel) === null &&
			zoneRefusal(q, zone) === null,
	);
}

export const describeQuery = (
	query: AnyQuery,
	actor: Actor,
	channel: Channel,
) =>
	typeof query.description === "function"
		? query.description(actor, channel)
		: query.description;

export const queryInput = (query: AnyQuery, actor: Actor): z.ZodObject =>
	resolved(query.input, actor);

async function audit<I, O>(
	policy: AuditPolicy<I, O>,
	actor: Actor,
	channel: Channel,
	input: I,
	output: O,
) {
	if (policy === "none") return;
	const origin = originOf(actor, channel);
	for (const rule of policy) {
		if (rule.kind === "search") {
			await recordSearch(db, actor.id, rule.title(input), origin);
			continue;
		}
		if (rule.kind === "view-resource") {
			const resource = rule.resource(output);
			if (resource)
				await recordView(pool, {
					userId: actor.id,
					action: rule.action,
					resource,
					personIds: resource.people,
					origin,
				});
			continue;
		}
		if (rule.tokenOnly && actor.auth.kind !== "token") continue;
		await recordPeople(pool, {
			action: "view",
			userId: actor.id,
			personIds: [...rule.people(output)],
			origin,
		});
	}
}

export async function executeQuery<O = Record<string, unknown>>(
	query: TypedQuery<O>,
	actor: Actor,
	channel: ToolChannel,
	raw: unknown,
	context: ToolContext,
): Promise<O>;
export async function executeQuery<O = Record<string, unknown>>(
	query: TypedQuery<O>,
	actor: Actor,
	channel: "ui",
	raw: unknown,
	context?: PageContext,
): Promise<O>;
export async function executeQuery<O = Record<string, unknown>>(
	query: TypedQuery<O>,
	actor: Actor,
	channel: Channel,
	raw: unknown,
	{ zone, ...context }: PageContext = {},
): Promise<O> {
	const violation = zoneRefusal(query, zone);
	if (violation) throw new TrustZoneViolation(violation);
	const refusal = refusalOf(query, actor, channel);
	if (refusal) throw new DomainError(refusal);
	const input = queryInput(query, actor).parse(raw);
	const output = await query.run(actor, input, {
		...context,
		origin: originOf(actor, channel),
	});
	await audit(query.audit, actor, channel, input, output);
	return output as O;
}

type AnyMutate = MutateCommand<WorkspaceOpKind>;

type AnyCommand = Gate & {
	input: z.ZodObject | ((channel: Channel) => z.ZodObject);
	execute: (tx: PoolClient, actor: Actor, op: unknown) => Promise<Outcome>;
	summarize?: (written: Written[]) => string;
	auditAs?: "talent-remove";
};

const commandOf = (kind: CommandKind) =>
	COMMANDS[kind] as unknown as AnyCommand;

const BATCH_KINDS = (Object.keys(COMMANDS) as CommandKind[]).filter(
	(kind): kind is WorkspaceOpKind => COMMANDS[kind].effect === "mutate",
);

const mutateOf = (kind: WorkspaceOpKind) =>
	COMMANDS[kind] as unknown as AnyMutate;

const commandInput = (
	command: { input: z.ZodObject | ((channel: Channel) => z.ZodObject) },
	channel: Channel,
) => resolved(command.input, channel);

function unionOf(options: z.ZodObject[]) {
	const [first, ...rest] = options;
	return first ? z.discriminatedUnion("kind", [first, ...rest]) : null;
}

const batchSchema = (channel: Channel) => {
	const union = unionOf(
		BATCH_KINDS.filter((kind) => mutateOf(kind).channels.includes(channel)).map(
			(kind) => commandInput(mutateOf(kind), channel),
		),
	);
	if (!union) throw new DomainError("这个入口没有可执行的操作");
	return z.array(union).min(1).max(WORKSPACE_OPS_MAX) as unknown as z.ZodType<
		WorkspaceOp[]
	>;
};

export function commandsFor(actor: Actor, channel: Channel): AnyMutate[] {
	return BATCH_KINDS.map(mutateOf).filter(
		(command) => refusalOf(command, actor, channel) === null,
	);
}

export function operationGuideFor(actor: Actor, channel: Channel): string[] {
	return commandsFor(actor, channel).map((command) =>
		resolved(command.guide, channel),
	);
}

export function operationsSchemaFor(actor: Actor, channel: Channel) {
	const union = unionOf(
		commandsFor(actor, channel).map((command) =>
			commandInput(command, channel),
		),
	);
	return union
		? z.object({
				operations: z.array(union).min(1).max(WORKSPACE_OPS_MAX),
			})
		: null;
}

export type ProposalInput = {
	resume?: "new" | number;
	rows: (
		| { op: WorkspaceOp; ref?: string }
		| { draft: AmbiguousDraft; reason: string; ref?: string }
		| DraftUpdate
		| { key: string; remove: true }
	)[];
};

export function proposeSchemaFor(
	actor: Actor,
): z.ZodType<ProposalInput> | null {
	const available = commandsFor(actor, "copilot");
	const union = unionOf(
		available.map((command) => commandInput(command, "copilot")),
	);
	if (!union) return null;
	const drafts = unionOf(
		available.flatMap((command) =>
			command.ambiguousDraft ? [command.ambiguousDraft] : [],
		),
	);
	const ref = z
		.string()
		.regex(/^\[\[M[1-9]\d*\]\]$/)
		.optional();
	const touch = actor.abilities["pool:operate"];
	const fields = {
		...(touch && draftTouchFields),
		...(actor.abilities["list:write"] && draftMemberFields),
	};
	const row = z.union([
		z.strictObject({ op: union, ref }),
		...(drafts
			? [
					z.strictObject({
						draft: drafts,
						reason: z.string().trim().min(1).max(200),
						ref,
					}),
				]
			: []),
		z.strictObject({ key: proposalKey, remove: z.literal(true) }),
		z.strictObject({
			key: proposalKey,
			personId: z.string().min(1).max(64).optional(),
			set: z.strictObject(fields).optional(),
			...(touch && {
				clear: z.array(draftClearField).min(1).max(3).optional(),
			}),
		}),
	]);
	return z
		.strictObject({
			resume: z.union([z.literal("new"), z.int().positive()]).optional(),
			rows: z
				.array(row)
				.max(WORKSPACE_OPS_MAX, `单次最多整理 ${WORKSPACE_OPS_MAX} 项操作`),
		})
		.refine(
			(v) => v.rows.length > 0 || typeof v.resume === "number",
			"请说明要整理的内容",
		) as unknown as z.ZodType<ProposalInput>;
}

export type CommitOptions = {
	/** 用户看过的那份预检的指纹：与这次真实执行的结果一致才提交，其中要先确认的项视为已确认。 */
	expectedDigest?: string;
	/** 同一个键只执行一次，重复提交同一批操作直接返回上一次的回执。 */
	idempotencyKey?: string;
	/** 审计里记的入口；用户在页面上确认 AI 助手整理的操作时，规则按页面算，入口记成助手。 */
	via?: Channel;
};

type Attempt =
	| { outcome: Outcome; refusal?: never }
	/** gated：入口、模块或权限这一关就没过，操作没有执行，也没有读任何人。 */
	| { outcome?: never; refusal: string; target: string; gated: boolean };

/** 在调用方事务里的一个保存点内执行一项操作：业务拒绝或异常只回滚这一项，后面的操作照常进行，并能看到前面已生效的改动。 */
async function attempt(
	tx: PoolClient,
	actor: Actor,
	channel: Channel,
	op: CommandOp,
	index: number,
): Promise<Attempt> {
	const command = commandOf(op.kind);
	const refusal = refusalOf(command, actor, channel);
	if (refusal) return { refusal, target: COMMAND_LABEL[op.kind], gated: true };
	const savepoint = `op_${index}`;
	await tx.query(`savepoint ${savepoint}`);
	try {
		const outcome = await command.execute(tx, actor, op);
		await tx.query(`release savepoint ${savepoint}`);
		return { outcome };
	} catch (error) {
		await tx.query(`rollback to savepoint ${savepoint}`);
		await tx.query(`release savepoint ${savepoint}`);
		return {
			refusal: failureMessage(error),
			target:
				(error instanceof DomainError && error.target) ||
				COMMAND_LABEL[op.kind],
			gated: false,
		};
	}
}

/** 操作里点到的人：被拒绝的操作也会在说明里露出对方姓名，预检的访问记录要把他们算上。 */
export function referencedPeople(value: unknown, found = new Set<string>()) {
	if (Array.isArray(value)) {
		for (const item of value) referencedPeople(item, found);
		return found;
	}
	if (!value || typeof value !== "object") return found;
	for (const [key, inner] of Object.entries(value)) {
		if (key === "personId" && typeof inner === "string") found.add(inner);
		else if (key === "people" && Array.isArray(inner)) {
			for (const item of inner) {
				if (typeof item === "string") found.add(item);
				else referencedPeople(item, found);
			}
		} else referencedPeople(inner, found);
	}
	return found;
}

type Verdict = Omit<OperationPreviewItem, "index" | "kind">;

const verdictOf = (outcome: Outcome): Verdict => ({
	status: outcome.needsConfirm ? "needs_confirm" : "ready",
	target: outcome.target,
	diff: outcome.diff,
	warning:
		outcome.needsConfirm ??
		outcome.warning ??
		(outcome.status === "skipped" ? outcome.message : undefined),
});

type AfterCommit = NonNullable<Outcome["afterCommit"]>;

type Performed = {
	items: OperationPreviewItem[];
	receipts: CommitReceipt[];
	written: Written[];
	afterCommit: AfterCommit[];
	/** 操作里点到、结果里露出姓名的人。 */
	people: Set<string>;
};

/**
 * 动手之前先把这批操作点到的人和清单按编号锁齐：各项是按用户给的次序逐个锁的，
 * 两批点到同样的人、次序相反时会互等。
 */
async function lockSubjects(tx: PoolClient, ops: readonly WorkspaceOp[]) {
	await lockFollowing(tx, [...referencedPeople(ops)]);
	const lists = ops.flatMap((op) => ("listId" in op ? [op.listId] : []));
	await tx.query(
		"select from sourcing_list where id=any($1::text[]) order by id for no key update",
		[lists],
	);
	await lockTouches(
		tx,
		ops.flatMap((op) => ("touchId" in op ? [op.touchId] : [])),
	);
}

/** 把一批操作真实执行一遍。留下还是撤回由调用方决定：预检回滚，执行则核对指纹后提交。 */
async function perform(
	tx: PoolClient,
	actor: Actor,
	channel: Channel,
	ops: readonly WorkspaceOp[],
): Promise<Performed> {
	const done: Performed = {
		items: [],
		receipts: [],
		written: [],
		afterCommit: [],
		people: new Set(),
	};
	await lockSubjects(tx, ops);
	for (const [index, op] of ops.entries()) {
		const { kind } = op;
		const tried = await attempt(tx, actor, channel, op, index);
		if (!tried.outcome) {
			if (!tried.gated) referencedPeople(op, done.people);
			const { target, refusal } = tried;
			done.items.push({
				index,
				kind,
				status: "blocked",
				target,
				diff: [],
				reason: refusal,
			});
			done.receipts.push({ index, kind, status: "failed", message: refusal });
			continue;
		}
		const { outcome } = tried;
		referencedPeople(op, done.people);
		for (const id of outcome.people) done.people.add(id);
		done.items.push({ index, kind, ...verdictOf(outcome) });
		done.receipts.push({
			index,
			kind,
			status: outcome.status,
			message: outcome.message,
			listId: outcome.listId,
		});
		if (outcome.status !== "applied") continue;
		done.written.push({ kind, people: outcome.people, label: outcome.label });
		if (outcome.afterCommit) done.afterCommit.push(outcome.afterCommit);
	}
	return done;
}

/** 预检结果交给外部令牌之前，记下其中露出姓名、且这个账号看得到的人；须在撤回之前、改动还看得到时取。 */
async function visiblePeople(
	tx: PoolClient,
	actor: Actor,
	people: ReadonlySet<string>,
) {
	if (actor.auth.kind !== "token") return [];
	const { rows } = await asReader(tx, actor.id, () =>
		tx.query<{ person_id: string }>(
			"select person_id from person_card where person_id=any($1)",
			[[...people]],
		),
	);
	return rows.map((p) => p.person_id);
}

const recordShown = (
	store: Queryable,
	actor: Actor,
	channel: Channel,
	personIds: string[],
) =>
	recordPeople(store, {
		action: "view",
		userId: actor.id,
		personIds,
		origin: originOf(actor, channel),
	});

function canonical(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonical);
	if (!value || typeof value !== "object") return value;
	return Object.fromEntries(
		Object.entries(value)
			.filter(([, inner]) => inner !== undefined)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
			.map(([key, inner]) => [key, canonical(inner)]),
	);
}

const sha256 = (value: unknown) =>
	createHash("sha256")
		.update(JSON.stringify(canonical(value)))
		.digest("hex");

function digestOf(
	actor: Actor,
	ops: readonly CommandOp[],
	items: readonly Verdict[],
) {
	const seen = items.map(({ status, target, diff, reason, warning }) => ({
		status,
		target,
		diff,
		reason: reason ?? (status === "needs_confirm" ? warning : undefined),
	}));
	return sha256({ actor: actor.id, ops, items: seen });
}

/** 这次执行能不能留下：带了指纹的要与真实结果一致，没带的不能有需要先确认的项。 */
function haltOf(
	expectedDigest: string | undefined,
	digest: string,
	items: readonly Verdict[],
): "drifted" | "needs_confirm" | null {
	if (expectedDigest !== undefined)
		return digest === expectedDigest ? null : "drifted";
	return items.some((item) => item.status === "needs_confirm")
		? "needs_confirm"
		: null;
}

/** 预检：整批在一个事务里真实执行一遍，后面的操作看得到前面的效果，结束时无条件回滚。 */
export async function planCommands(
	actor: Actor,
	channel: Channel,
	input: unknown,
): Promise<OperationPlan> {
	const ops = batchSchema(channel).parse(input);
	const { items, shown } = await withDryRun(async (tx) => {
		const { items, people } = await perform(tx, actor, channel, ops);
		return { items, shown: await visiblePeople(tx, actor, people) };
	});
	await recordShown(pool, actor, channel, shown);
	return { items, digest: digestOf(actor, ops, items) };
}

function summaryOf(written: Written[]) {
	const parts = [...Map.groupBy(written, (w) => w.kind)].map(
		([kind, items]) => {
			const custom = commandOf(kind).summarize;
			if (custom) return custom(items);
			const label = COMMAND_LABEL[kind];
			const people = new Set(items.flatMap((w) => w.people)).size;
			return people ? `${label} ${people} 人` : `${label} ${items.length} 项`;
		},
	);
	return parts.join("；");
}

/** 生效的操作合记一条审计，与业务写入同在调用方的事务里：审计写不进去，业务也不提交。 */
async function recordWritten(
	tx: PoolClient,
	actor: Actor,
	via: Channel,
	written: Written[],
) {
	const origin = originOf(actor, via);
	const { own = [], pooled = [] } = Object.groupBy(written, (w) =>
		commandOf(w.kind).auditAs ? "own" : "pooled",
	);
	for (const w of own) {
		const action = commandOf(w.kind).auditAs;
		if (action)
			await recordPeople(tx, {
				action,
				userId: actor.id,
				personIds: w.people,
				origin,
			});
	}
	if (!pooled.length) return;
	await recordWorkspaceOp(tx, {
		userId: actor.id,
		text: summaryOf(pooled),
		personIds: pooled.flatMap((w) => w.people),
		origin,
	});
}

function resultOf(receipts: CommitReceipt[]): CommitResult {
	const count = (status: CommitReceipt["status"]) =>
		receipts.filter((r) => r.status === status).length;
	return {
		applied: count("applied"),
		skipped: count("skipped"),
		failed: count("failed"),
		receipts,
	};
}

async function settle(hooks: readonly AfterCommit[]) {
	for (const hook of hooks)
		await hook().catch((error) =>
			console.error("写操作提交后的收尾没有完成", error),
		);
}

/** 同一个键已经用在另一批操作上。 */
export class IdempotencyConflict extends DomainError {
	constructor() {
		super("幂等键已用于不同的操作");
	}
}

export type Committed =
	| {
			status: "committed";
			result: CommitResult;
			/** 这个幂等键此前已经提交过，这次没有再执行。 */
			replayed: boolean;
			afterCommit: AfterCommit[];
	  }
	| Exclude<CommitOutcome, { status: "committed" }>;

/** 锁住幂等键并取回上一次的回执；同一个键换了账号或换了操作就拒绝。 */
async function replayOf(
	tx: PoolClient,
	actor: Actor,
	key: string,
	opsHash: string,
): Promise<CommitReceipt[] | null> {
	await tx.query(
		"select pg_advisory_xact_lock(hashtextextended('talent_op_commit:' || current_schema() || ':' || $1, 0))",
		[key],
	);
	const {
		rows: [done],
	} = await tx.query<{
		actor_id: string;
		ops_hash: string;
		receipts: CommitReceipt[];
	}>(
		"select actor_id,ops_hash,receipts from operation_commit where idempotency_key=$1",
		[key],
	);
	if (!done) return null;
	// 升级前的回执没有记下操作，只能认键。
	if (
		done.actor_id !== actor.id ||
		(done.ops_hash !== "" && done.ops_hash !== opsHash)
	)
		throw new IdempotencyConflict();
	return done.receipts;
}

/**
 * 在调用方的事务里执行一批操作。整批只真实执行一遍，行锁一直拿到提交：
 * 用这一遍的结果核对指纹，对不上或缺确认就整批撤回并交回当前的预检，核对的与留下的始终是同一份。
 * 审计与幂等回执同在这一个事务，调用方可以把自己的记录（如 AI 助手的提议状态）与它一起提交。
 */
export async function commitWithin(
	tx: PoolClient,
	actor: Actor,
	channel: Channel,
	input: unknown,
	{
		expectedDigest,
		idempotencyKey,
		via = channel,
		replayOnly,
		itemKeys,
	}: CommitOptions & {
		replayOnly?: boolean;
		itemKeys?: readonly string[];
	} = {},
): Promise<Committed> {
	const ops = batchSchema(channel).parse(input);
	const opsHash = sha256(itemKeys ? { itemKeys, ops } : ops);
	if (idempotencyKey !== undefined) {
		const receipts = await replayOf(tx, actor, idempotencyKey, opsHash);
		if (receipts)
			return {
				status: "committed",
				result: resultOf(receipts),
				replayed: true,
				afterCommit: [],
			};
	}
	if (replayOnly) throw new IdempotencyConflict();
	await tx.query("savepoint commit_batch");
	const done = await perform(tx, actor, channel, ops);
	const plan = { items: done.items, digest: digestOf(actor, ops, done.items) };
	const halted = haltOf(expectedDigest, plan.digest, plan.items);
	if (halted) {
		const shown = await visiblePeople(tx, actor, done.people);
		await tx.query("rollback to savepoint commit_batch");
		await recordShown(tx, actor, via, shown);
		return { status: halted, plan };
	}
	await recordWritten(tx, actor, via, done.written);
	if (idempotencyKey !== undefined)
		await tx.query(
			"insert into operation_commit(idempotency_key,actor_id,ops_hash,receipts) values($1,$2,$3,$4)",
			[idempotencyKey, actor.id, opsHash, JSON.stringify(done.receipts)],
		);
	return {
		status: "committed",
		result: resultOf(done.receipts),
		replayed: false,
		afterCommit: done.afterCommit,
	};
}

/** commitWithin 所在的事务提交之后调用：做那些只能在提交后做的事，并收成可以交给调用方的结果。 */
export async function settleCommitted(
	committed: Committed,
): Promise<CommitOutcome> {
	if (committed.status !== "committed") return committed;
	await settle(committed.afterCommit);
	return { status: "committed", result: committed.result };
}

/** 执行：整批一个事务，单项失败只回滚那一项；审计与业务写入一起提交。 */
export async function commitCommands(
	actor: Actor,
	channel: Channel,
	input: unknown,
	options?: CommitOptions,
): Promise<CommitOutcome> {
	return settleCommitted(
		await withTransaction((tx) =>
			commitWithin(tx, actor, channel, input, options),
		),
	);
}

type CommandOf<K extends CommandKind> = (typeof COMMANDS)[K];
type ResultOf<K extends CommandKind> =
	Awaited<ReturnType<CommandOf<K>["execute"]>> extends Outcome<infer R>
		? R
		: never;

const CHANGED = "这位候选人的情况刚有变化，看过后再确认";

/**
 * 页面上逐条提交的一项写操作：与批量执行走同一个 execute 和同一套核对，审计同在一个事务里。
 * 不需要确认的一次往返就提交；需要确认或带来的 digest 对不上时什么都不留，返回原因与当前的 digest。
 */
export async function submitCommand<K extends CommandKind>(
	actor: Actor,
	channel: Channel,
	op: OpOf<K>,
	expectedDigest?: string,
): Promise<Submitted<ResultOf<K>>> {
	const command = commandOf(op.kind);
	const refusal = refusalOf(command, actor, channel);
	if (refusal) throw new DomainError(refusal);
	const parsed = commandInput(command, channel).parse(op) as CommandOp;
	const done = await withTransaction(async (tx) => {
		await tx.query("savepoint commit_batch");
		const outcome = await command.execute(tx, actor, parsed);
		const verdict = verdictOf(outcome);
		const digest = digestOf(actor, [parsed], [verdict]);
		if (haltOf(expectedDigest, digest, [verdict])) {
			await tx.query("rollback to savepoint commit_batch");
			return { reason: outcome.needsConfirm ?? CHANGED, digest };
		}
		if (outcome.status === "applied")
			await recordWritten(tx, actor, channel, [
				{ kind: op.kind, people: outcome.people, label: outcome.label },
			]);
		return outcome as Outcome<ResultOf<K>>;
	});
	if ("digest" in done) return { needsConfirm: true, ...done };
	if (done.afterCommit) await settle([done.afterCommit]);
	return { needsConfirm: false, result: done.result };
}

/** 不会要求确认的单条写操作：直接交回结果。 */
export async function runCommand<K extends CommandKind>(
	actor: Actor,
	channel: Channel,
	op: OpOf<K>,
): Promise<ResultOf<K>> {
	const done = await submitCommand(actor, channel, op);
	if (done.needsConfirm) throw new DomainError(done.reason);
	return done.result;
}
