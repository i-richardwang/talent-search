import "@tanstack/react-start/server-only";
import { z } from "zod";
import type { Ability } from "#/kernel/auth";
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
	recordPeople,
	recordSearch,
	recordWorkspaceOp,
} from "#/platform/audit/audit";
import { type Actor, deniedReason } from "#/platform/auth/access";
import { db, pool } from "#/platform/db";
import { moduleEnabled } from "#/platform/runtime/deployment";
import { COMMANDS, QUERIES } from "./catalog";
import { failureMessage } from "./errors";
import { gather } from "./facts";
import type {
	AnyQuery,
	Applied,
	AuditPolicy,
	CapabilityModule,
	Channel,
	MutateCommand,
	RunContext,
	ToolQuery,
	TypedQuery,
	Written,
} from "./registry";
import { blocked } from "./verdict";

const READ_ONLY_TOKEN = "当前令牌只能查看，不能修改数据";

type Gate = {
	module: CapabilityModule;
	ability?: Ability;
	channels: readonly Channel[];
	prerequisite?: () => string | null;
};

/** 助手与外部 MCP 本身是可选模块，模块关闭时这两个入口上什么都不投射。 */
const CHANNEL_MODULE: Record<Channel, ModuleId | null> = {
	ui: null,
	copilot: "copilot",
	mcp: "mcp",
};

/** 入口、模块、账号能力三道门，任何一道不通过都给出中文原因。 */
function refusalOf(gate: Gate, actor: Actor, channel: Channel): string | null {
	const entry = CHANNEL_MODULE[channel];
	if (entry && !moduleEnabled(entry)) return moduleClosedMessage(entry);
	if (!gate.channels.includes(channel))
		return "这项操作只能在页面上逐条确认后执行";
	if (gate.module !== "core" && !moduleEnabled(gate.module))
		return moduleClosedMessage(gate.module);
	if (gate.ability && !actor.abilities[gate.ability])
		return deniedReason(gate.ability);
	return gate.prerequisite?.() ?? null;
}

const resolved = <T>(value: T | ((arg: never) => T), arg: unknown): T =>
	typeof value === "function"
		? (value as (arg: unknown) => T)(arg)
		: (value as T);

/* ---------------- 查询 ---------------- */

/**
 * 调用方所在的信任区：给出时只放行数据等级不高于它的能力。
 * 模型驱动的入口须给出自己的区域，避免把更高等级的数据交给只能承接低等级的模型。
 */
type ZoneGate = { zone?: TrustZone };

function zoneRefusal(query: AnyQuery, zone: TrustZone | undefined) {
	return zone && !zoneAllows(zone, query.privacy)
		? `${query.id} 的结果属于 ${query.privacy} 区，${zone} 区不能使用`
		: null;
}

/** 当前账号在助手或 MCP 上能用的只读工具，按目录顺序。 */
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

export const describeQuery = (query: AnyQuery, actor: Actor) =>
	resolved(query.description, actor);

export const queryInput = (query: AnyQuery, actor: Actor): z.ZodObject =>
	resolved(query.input, actor);

async function audit<I, O>(
	policy: AuditPolicy<I, O>,
	actor: Actor,
	input: I,
	output: O,
) {
	if (policy === "none") return;
	for (const rule of policy) {
		if (rule.kind === "search") {
			await recordSearch(db, actor.id, rule.title(input));
			continue;
		}
		if (rule.tokenOnly && actor.auth.kind !== "token") continue;
		await recordPeople(pool, {
			action: "view",
			userId: actor.id,
			personIds: [...rule.people(output)],
		});
	}
}

/** 执行一项只读能力：门禁、按账号裁剪的入参校验、运行，再按声明写完审计才返回。 */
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
	if (refusal) throw new Error(refusal);
	const input = queryInput(query, actor).parse(raw);
	const output = await query.run(actor, input, context);
	await audit(query.audit, actor, input, output);
	return output as O;
}

/* ---------------- 命令 ---------------- */

type AnyMutate = MutateCommand<WorkspaceOpKind>;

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

/** 某入口上全部常规修改的结构，用于解析；能否执行再逐项按门禁判断。 */
const batchSchema = (channel: Channel) => {
	const union = unionOf(
		BATCH_KINDS.filter((kind) => mutateOf(kind).channels.includes(channel)).map(
			(kind) => commandInput(mutateOf(kind), channel),
		),
	);
	if (!union) throw new Error("这个入口没有可执行的操作");
	return z.array(union).min(1).max(WORKSPACE_OPS_MAX) as unknown as z.ZodType<
		WorkspaceOp[]
	>;
};

/** 当前账号在这个入口能发起的常规修改，按目录顺序。 */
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

/**
 * 按账号能力与部署模块裁剪出的批量操作结构：外部 MCP 与界面只看到能做的命令，
 * 没有任何可用命令时返回 null，入口就不出现写操作。
 */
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

/**
 * 整理助手的提议结构：能确定的操作与因重名待用户挑人的草稿，都只含账号能做的命令。
 * 助手通道的各命令结构都是界面结构的子集，解析结果按完整契约类型交出。
 */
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

/** 预检只读：在一个只读快照里解析全部引用并逐项给出状态，不写任何业务数据。 */
export async function planCommands(
	actor: Actor,
	channel: Channel,
	input: unknown,
): Promise<OperationPreviewItem[]> {
	const ops = batchSchema(channel).parse(input);
	const facts = await gather(
		actor,
		ops.map((op) => mutateOf(op.kind).refs?.(op, actor) ?? {}),
	);
	const items = ops.map((op, index): OperationPreviewItem => {
		const command = mutateOf(op.kind);
		const target = command.target(facts, op);
		const refusal = actor.canWrite
			? refusalOf(command, actor, channel)
			: READ_ONLY_TOKEN;
		return {
			index,
			kind: op.kind,
			...(refusal
				? blocked(target, refusal)
				: command.plan(actor, facts, op, target)),
		};
	});
	if (actor.auth.kind === "token")
		await recordPeople(pool, {
			action: "view",
			userId: actor.id,
			personIds: [...facts.people.keys()],
		});
	return items;
}

function summaryOf(actor: Actor, written: Written[]) {
	const parts = [...Map.groupBy(written, (w) => w.kind)].map(
		([kind, items]) => {
			const custom = mutateOf(kind).summarize;
			if (custom) return custom(items);
			const label = COMMAND_LABEL[kind];
			const people = new Set(items.flatMap((w) => w.people)).size;
			return people ? `${label} ${people} 人` : `${label} ${items.length} 项`;
		},
	);
	const via =
		actor.auth.kind === "token" ? `经访问令牌 ${actor.auth.prefix}：` : "";
	return `${via}${parts.join("；")}`;
}

/**
 * 逐项委托领域服务执行，每项各自短事务、各自加锁，不把整批揉成一个长事务；
 * 一项失败不影响其他项，回执逐项说明。成功写入的项合记一条审计。
 */
export async function commitCommands(
	actor: Actor,
	channel: Channel,
	input: unknown,
): Promise<CommitResult> {
	if (!actor.canWrite) throw new Error(READ_ONLY_TOKEN);
	const ops = batchSchema(channel).parse(input);
	const receipts: CommitReceipt[] = [];
	const written: Written[] = [];
	for (const [index, op] of ops.entries()) {
		const command = mutateOf(op.kind);
		try {
			const refusal = refusalOf(command, actor, channel);
			if (refusal) throw new Error(refusal);
			const {
				people,
				label,
				result: _,
				...outcome
			} = await command.commit(actor, op);
			receipts.push({ index, kind: op.kind, ...outcome });
			if (outcome.status === "applied")
				written.push({ kind: op.kind, people, label });
		} catch (error) {
			receipts.push({
				index,
				kind: op.kind,
				status: "failed",
				message: failureMessage(error),
			});
		}
	}
	if (written.length) {
		try {
			await recordWorkspaceOp(
				pool,
				actor.id,
				summaryOf(actor, written),
				written.flatMap((w) => w.people),
			);
		} catch (error) {
			// 各业务项已独立提交，审计落盘异常只记日志、照常返回回执，避免调用方误判失败后重复提交非幂等联系。
			console.error("工作台操作审计写入失败", error);
		}
	}
	const count = (status: CommitReceipt["status"]) =>
		receipts.filter((r) => r.status === status).length;
	return {
		applied: count("applied"),
		skipped: count("skipped"),
		failed: count("failed"),
		receipts,
	};
}

type CommandOf<K extends CommandKind> = (typeof COMMANDS)[K];
type ResultOf<K extends CommandKind> =
	Awaited<ReturnType<CommandOf<K>["commit"]>> extends Applied<infer R>
		? R
		: never;

/** 界面逐条执行一项命令（含只能在界面上确认的删除），交回领域服务的原始结果。 */
export async function runCommand<K extends CommandKind>(
	actor: Actor,
	channel: Channel,
	op: OpOf<K>,
): Promise<ResultOf<K>> {
	const command = COMMANDS[op.kind] as unknown as {
		module: CapabilityModule;
		ability: Ability;
		channels: readonly Channel[];
		input: z.ZodObject | ((channel: Channel) => z.ZodObject);
		commit: (actor: Actor, op: unknown) => Promise<Applied<ResultOf<K>>>;
	};
	if (!actor.canWrite) throw new Error(READ_ONLY_TOKEN);
	const refusal = refusalOf(command, actor, channel);
	if (refusal) throw new Error(refusal);
	const parsed = commandInput(command, channel).parse(op);
	return (await command.commit(actor, parsed)).result;
}
