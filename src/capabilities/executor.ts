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
	ambiguousSchema,
	COMMAND_LABEL,
	COPILOT_AMBIGUOUS_MAX,
	type CommandKind,
	type CommandOp,
	type CommitReceipt,
	type CommitResult,
	type CopilotAmbiguous,
	type OperationPreviewItem,
	type OpOf,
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
import { withDryRun, withTransaction } from "#/platform/db/transaction";
import { moduleEnabled } from "#/platform/runtime/deployment";
import { COMMANDS, QUERIES } from "./catalog";
import { failureMessage } from "./errors";
import type {
	AnyQuery,
	AuditPolicy,
	CapabilityModule,
	Channel,
	Done,
	ExecuteOptions,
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

type ZoneGate = { zone?: TrustZone };

function zoneRefusal(query: AnyQuery, zone: TrustZone | undefined) {
	return zone && !zoneAllows(zone, query.privacy)
		? `${query.id} 的结果属于 ${query.privacy} 区，${zone} 区不能使用`
		: null;
}

export function queriesFor(
	actor: Actor,
	channel: Exclude<Channel, "ui">,
	{
		queries = QUERIES,
		zone,
	}: ZoneGate & { queries?: readonly AnyQuery[] } = {},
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
	channel: Channel,
	raw: unknown,
	{ zone, ...context }: RunContext & ZoneGate = {},
): Promise<O> {
	const violation = zoneRefusal(query, zone);
	if (violation) throw new TrustZoneViolation(violation);
	const refusal = refusalOf(query, actor, channel);
	if (refusal) throw new DomainError(refusal);
	const input = queryInput(query, actor).parse(raw);
	const output = await query.run(actor, input, context);
	await audit(query.audit, actor, channel, input, output);
	return output as O;
}

type AnyMutate = MutateCommand<WorkspaceOpKind>;

type AnyCommand = Gate & {
	input: z.ZodObject | ((channel: Channel) => z.ZodObject);
	execute: (
		tx: PoolClient,
		actor: Actor,
		op: unknown,
		options: ExecuteOptions,
	) => Promise<Outcome>;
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
	operations?: WorkspaceOp[];
	ambiguous?: CopilotAmbiguous[];
};

export function proposeSchemaFor(
	actor: Actor,
): z.ZodType<ProposalInput> | null {
	const available = commandsFor(actor, "copilot");
	const union = unionOf(
		available.map((command) => commandInput(command, "copilot")),
	);
	if (!union) return null;
	const drafts = available.flatMap((command) =>
		command.ambiguousDraft ? [command.ambiguousDraft] : [],
	);
	const ambiguous = drafts.length ? ambiguousSchema(drafts) : z.never();
	return z
		.object({
			operations: z.array(union).max(WORKSPACE_OPS_MAX).optional(),
			ambiguous: z.array(ambiguous).max(COPILOT_AMBIGUOUS_MAX).optional(),
		})
		.refine(
			(v) => Boolean(v.operations?.length || v.ambiguous?.length),
			"operations 与 ambiguous 至少一项不能为空",
		)
		.refine(
			(v) =>
				(v.operations?.length ?? 0) + (v.ambiguous?.length ?? 0) <=
				WORKSPACE_OPS_MAX,
			`单次最多整理 ${WORKSPACE_OPS_MAX} 项操作`,
		) as unknown as z.ZodType<ProposalInput>;
}

export type OperationPlan = {
	items: OperationPreviewItem[];
	/** 这批操作与预检结果的指纹；执行时带回来，表示用户确认的就是这一份。 */
	digest: string;
};

export type CommitOptions = {
	/** 预检给出的指纹：与当前状态重算的一致才执行，其中需要确认的接管视为已确认。 */
	expectedDigest?: string;
	/** 同一个键只执行一次，重复提交直接返回上一次的回执。 */
	idempotencyKey?: string;
	/** 审计里记的入口；用户在页面上确认 AI 助手整理的操作时，规则按页面算，入口记成助手。 */
	via?: Channel;
};

type Attempt =
	| { outcome: Outcome; refusal?: never }
	/** gated：入口、模块或权限这一关就没过，操作没有执行，也没有读任何人。 */
	| { outcome?: never; refusal: string; target: string; gated: boolean };

/**
 * 在调用方事务里的一个保存点内执行一项操作：业务拒绝或异常只回滚这一项，后面的操作照常进行，
 * 并能看到前面已生效的改动。执行时未获确认的接管连同它试做的改动一起回滚。
 */
async function attempt(
	tx: PoolClient,
	actor: Actor,
	channel: Channel,
	op: CommandOp,
	index: number,
	options: ExecuteOptions,
): Promise<Attempt> {
	const command = commandOf(op.kind);
	const refusal = refusalOf(command, actor, channel);
	if (refusal) return { refusal, target: COMMAND_LABEL[op.kind], gated: true };
	const savepoint = `op_${index}`;
	await tx.query(`savepoint ${savepoint}`);
	try {
		const outcome = await command.execute(tx, actor, op, options);
		if (options.mode === "commit" && outcome.status === "needs_confirm")
			await tx.query(`rollback to savepoint ${savepoint}`);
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
function referencedPeople(value: unknown, found = new Set<string>()) {
	if (Array.isArray(value)) {
		for (const item of value) referencedPeople(item, found);
		return found;
	}
	if (!value || typeof value !== "object") return found;
	for (const [key, inner] of Object.entries(value)) {
		if (key === "personId" && typeof inner === "string") found.add(inner);
		else if (key === "people" && Array.isArray(inner)) {
			for (const id of inner) if (typeof id === "string") found.add(id);
		} else referencedPeople(inner, found);
	}
	return found;
}

const blockedItem = (
	index: number,
	op: WorkspaceOp,
	{ target, refusal }: { target: string; refusal: string },
): OperationPreviewItem => ({
	index,
	kind: op.kind,
	status: "blocked",
	target,
	diff: [],
	reason: refusal,
});

/** 逐项试做，须在会被回滚的事务或保存点里调用。people 是预检结果里露出姓名的人。 */
async function previewIn(
	tx: PoolClient,
	actor: Actor,
	channel: Channel,
	ops: readonly WorkspaceOp[],
) {
	const items: OperationPreviewItem[] = [];
	const people = new Set<string>();
	for (const [index, op] of ops.entries()) {
		const tried = await attempt(tx, actor, channel, op, index, {
			mode: "preview",
		});
		if (!tried.outcome && tried.gated) {
			items.push(blockedItem(index, op, tried));
			continue;
		}
		referencedPeople(op, people);
		if (!tried.outcome) {
			items.push(blockedItem(index, op, tried));
			continue;
		}
		const { outcome } = tried;
		for (const id of outcome.people) people.add(id);
		items.push({
			index,
			kind: op.kind,
			status: outcome.status === "needs_confirm" ? "needs_confirm" : "ready",
			target: outcome.target,
			diff: outcome.diff,
			warning:
				outcome.status === "needs_confirm"
					? outcome.reason
					: (outcome.warning ??
						(outcome.status === "skipped" ? outcome.message : undefined)),
		});
	}
	const visible = await asReader(tx, actor.id, () =>
		tx.query<{ person_id: string }>(
			"select person_id from person_card where person_id=any($1)",
			[[...people]],
		),
	);
	return { items, people: visible.rows.map((p) => p.person_id) };
}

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

function digestOf(
	actor: Actor,
	ops: readonly WorkspaceOp[],
	items: readonly OperationPreviewItem[],
) {
	const seen = items.map(({ status, target, diff, reason, warning }) => ({
		status,
		target,
		diff,
		reason: reason ?? (status === "needs_confirm" ? warning : undefined),
	}));
	return createHash("sha256")
		.update(JSON.stringify(canonical({ actor: actor.id, ops, items: seen })))
		.digest("hex");
}

/** 预检：整批在一个事务里逐项试做，后面的操作看得到前面的效果，结束时无条件回滚。 */
export async function planCommands(
	actor: Actor,
	channel: Channel,
	input: unknown,
): Promise<OperationPlan> {
	const ops = batchSchema(channel).parse(input);
	const { items, people } = await withDryRun((tx) =>
		previewIn(tx, actor, channel, ops),
	);
	if (actor.auth.kind === "token")
		await recordPeople(pool, {
			action: "view",
			userId: actor.id,
			personIds: people,
			origin: originOf(actor, channel),
		});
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

type AfterCommit = () => Promise<void>;

async function settle(hooks: readonly AfterCommit[]) {
	for (const hook of hooks)
		await hook().catch((error) =>
			console.error("写操作提交后的收尾没有完成", error),
		);
}

/** commitWithin 所在的事务提交之后调用：做那些只能在提交后做的事。 */
export const settleCommitted = ({ afterCommit }: Committed) =>
	settle(afterCommit);

const DRIFTED = "数据在预检之后有变化，请重新预检后再执行";
const CONFIRM_FIRST = "需要先确认：";

export type Committed = {
	result: CommitResult;
	/** 这个幂等键此前已经提交过，这次没有再执行。 */
	replayed: boolean;
	afterCommit: AfterCommit[];
};

/**
 * 在调用方的事务里执行一批操作：逐项保存点、审计与幂等回执都在这一个事务里，
 * 调用方可以把自己的记录（如 AI 助手的提议状态）与它一起提交。
 */
export async function commitWithin(
	tx: PoolClient,
	actor: Actor,
	channel: Channel,
	input: unknown,
	{ expectedDigest, idempotencyKey, via = channel }: CommitOptions = {},
): Promise<Committed> {
	const ops = batchSchema(channel).parse(input);
	if (idempotencyKey !== undefined) {
		await tx.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [
			idempotencyKey,
		]);
		const {
			rows: [done],
		} = await tx.query<{ actor_id: string; receipts: CommitReceipt[] }>(
			"select actor_id,receipts from operation_commit where idempotency_key=$1",
			[idempotencyKey],
		);
		if (done) {
			if (done.actor_id !== actor.id)
				throw new DomainError("这次提交不属于当前账号");
			return {
				result: resultOf(done.receipts),
				replayed: true,
				afterCommit: [],
			};
		}
	}
	if (expectedDigest !== undefined) {
		await tx.query("savepoint verify");
		const { items } = await previewIn(tx, actor, channel, ops);
		await tx.query("rollback to savepoint verify");
		await tx.query("release savepoint verify");
		if (digestOf(actor, ops, items) !== expectedDigest)
			throw new DomainError(DRIFTED);
	}
	const receipts: CommitReceipt[] = [];
	const written: Written[] = [];
	const afterCommit: AfterCommit[] = [];
	for (const [index, op] of ops.entries()) {
		const { outcome, refusal } = await attempt(tx, actor, channel, op, index, {
			mode: "commit",
			approvedTakeover: expectedDigest !== undefined,
		});
		if (!outcome || outcome.status === "needs_confirm") {
			receipts.push({
				index,
				kind: op.kind,
				status: "failed",
				message: outcome ? `${CONFIRM_FIRST}${outcome.reason}` : refusal,
			});
			continue;
		}
		receipts.push({
			index,
			kind: op.kind,
			status: outcome.status,
			message: outcome.message,
			listId: outcome.listId,
		});
		if (outcome.status !== "applied") continue;
		written.push({
			kind: op.kind,
			people: outcome.people,
			label: outcome.label,
		});
		if (outcome.afterCommit) afterCommit.push(outcome.afterCommit);
	}
	await recordWritten(tx, actor, via, written);
	if (idempotencyKey !== undefined)
		await tx.query(
			"insert into operation_commit(idempotency_key,actor_id,receipts) values($1,$2,$3)",
			[idempotencyKey, actor.id, JSON.stringify(receipts)],
		);
	return { result: resultOf(receipts), replayed: false, afterCommit };
}

/** 执行：整批一个事务，单项失败只回滚那一项；审计与业务写入一起提交。 */
export async function commitCommands(
	actor: Actor,
	channel: Channel,
	input: unknown,
	options?: CommitOptions,
): Promise<CommitResult> {
	const { result, afterCommit } = await withTransaction((tx) =>
		commitWithin(tx, actor, channel, input, options),
	);
	await settle(afterCommit);
	return result;
}

type CommandOf<K extends CommandKind> = (typeof COMMANDS)[K];
type ResultOf<K extends CommandKind> =
	Awaited<ReturnType<CommandOf<K>["execute"]>> extends Outcome<infer R>
		? R
		: never;

/** 页面上逐条提交的一项写操作：与批量执行走同一个 execute，审计同在一个事务里。 */
export async function runCommand<K extends CommandKind>(
	actor: Actor,
	channel: Channel,
	op: OpOf<K>,
): Promise<ResultOf<K>> {
	const command = commandOf(op.kind);
	const refusal = refusalOf(command, actor, channel);
	if (refusal) throw new DomainError(refusal);
	const parsed = commandInput(command, channel).parse(op);
	const done = await withTransaction(async (tx) => {
		const outcome = await command.execute(tx, actor, parsed, {
			mode: "commit",
		});
		if (outcome.status === "needs_confirm")
			throw new DomainError(outcome.reason);
		if (outcome.status === "applied")
			await recordWritten(tx, actor, channel, [
				{ kind: op.kind, people: outcome.people, label: outcome.label },
			]);
		return outcome as Done<ResultOf<K>>;
	});
	if (done.afterCommit) await settle([done.afterCommit]);
	return done.result;
}
