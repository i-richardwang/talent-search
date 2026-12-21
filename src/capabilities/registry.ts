import "@tanstack/react-start/server-only";
import type { PoolClient } from "pg";
import type { z } from "zod";
import type { AuditResource, ResourceViewAction } from "#/kernel/audit";
import type { Ability } from "#/kernel/auth";
import type { ModuleId } from "#/kernel/modules";
import type { TrustZone } from "#/kernel/trust-zones";
import type {
	CommandKind,
	OperationPreviewItem,
	OpOf,
	PreviewDiffEntry,
	WorkspaceOpKind,
} from "#/kernel/workspace-ops";
import type { Actor } from "#/platform/auth/access";

export const CHANNELS = ["ui", "copilot", "mcp"] as const;
export type Channel = (typeof CHANNELS)[number];

export type CapabilityModule = ModuleId | "core";

export type ViewPeopleAudit<O> = {
	kind: "view-people";
	people: (output: O) => readonly string[];
	/** 网页会话不单独记列表查看；外部令牌返回非空名单前必须先写审计。 */
	tokenOnly?: boolean;
};

export type SearchAudit<I> = { kind: "search"; title: (input: I) => string };

/** 打开单份资源：同一账号同一天只留一条，预取与刷新不重复记；没有资源（找不到）时不记。 */
export type ViewResourceAudit<O> = {
	kind: "view-resource";
	action: ResourceViewAction;
	resource: (
		output: O,
	) => { type: AuditResource; id: string; people: readonly string[] } | null;
};

export type AuditRule<I, O> =
	| ViewPeopleAudit<O>
	| SearchAudit<I>
	| ViewResourceAudit<O>;

/** 审计在返回结果前按序落盘，写失败则整次请求失败。 */
export type AuditPolicy<I, O> = "none" | readonly AuditRule<I, O>[];

export type QueryCapability<
	S extends z.ZodObject = z.ZodObject,
	O = unknown,
> = {
	id: string;
	toolName?: string;
	module: CapabilityModule;
	ability?: Ability;
	privacy: TrustZone;
	channels: readonly Channel[];
	audit: AuditPolicy<z.output<S>, O>;
	activity?: string;
	prerequisite?: () => string | null;
	/** false 表示会留下可见记录（如新建搜索链），MCP 不标 readOnlyHint。 */
	readOnly?: boolean;
	serial?: true;
	description: string | ((actor: Actor, channel: Channel) => string);
	input: S | ((actor: Actor) => S);
	run: (actor: Actor, input: z.output<S>, context: RunContext) => Promise<O>;
};

export type RunContext = {
	signal?: AbortSignal;
	progress?: (label: string) => void;
	artifact?: (kind: string, payload: unknown) => void;
};

export type AnyQuery = QueryCapability<z.ZodObject, Record<string, unknown>>;

export type ToolQuery = AnyQuery & { toolName: string; activity: string };

type Projection =
	| { channels: readonly ["ui"]; toolName?: never; activity?: never }
	| { channels: readonly Channel[]; toolName: string; activity: string };

declare const OUTPUT: unique symbol;

/** 擦除类型后凭此标记在 executeQuery 还原返回类型。 */
export type TypedQuery<O> = AnyQuery & { readonly [OUTPUT]?: O };

export function defineQuery<S extends z.ZodObject, O extends object | null>(
	spec: Omit<
		QueryCapability<S, O>,
		"audit" | "channels" | "toolName" | "activity"
	> &
		Projection & {
			audit: AuditPolicy<z.output<S>, NoInfer<O>>;
		},
): TypedQuery<O> {
	return spec as unknown as TypedQuery<O>;
}

export type Effect = "mutate" | "destructive" | "admin";

export type ChannelsOf<E extends Effect> = E extends "mutate"
	? readonly Channel[]
	: readonly "ui"[];

export type Verdict = Omit<OperationPreviewItem, "index" | "kind">;

export type ExecuteMode = "preview" | "commit";

export type ExecuteOptions = {
	mode: ExecuteMode;
	/** 用户看过与当前状态逐项一致的预检后确认：需要确认的接管可以直接生效。 */
	approvedTakeover?: boolean;
};

type Effected = {
	target: string;
	diff: PreviewDiffEntry[];
	people: readonly string[];
};

export type Done<R = unknown> = Effected & {
	status: "applied" | "skipped";
	message: string;
	/** 预检时提醒用户留意的话；没有实际变化时默认用 message。 */
	warning?: string;
	listId?: string;
	label?: string;
	result: R;
	/** 事务提交后才能做的事（如叫醒后台任务），失败不影响已提交的结果。 */
	afterCommit?: () => Promise<void>;
};

/** 预检时改动已在事务里试做，后续操作看到的是确认之后的状态；执行时未获确认则什么都不改。 */
export type NeedsConfirm = Effected & {
	status: "needs_confirm";
	reason: string;
};

export type Outcome<R = unknown> = Done<R> | NeedsConfirm;

export type Written = {
	kind: CommandKind;
	people: readonly string[];
	label?: string;
};

/**
 * 一项写操作只有这一个事务函数：预检在事务里执行后整体回滚，执行则提交，两边走的是同一套规则。
 * 业务拒绝抛 DomainError；审计由执行器在同一个事务里统一写。
 */
type CommandBase<K extends CommandKind, E extends Effect, R> = {
	kind: K;
	label: string;
	module: ModuleId;
	ability: Ability;
	effect: E;
	channels: ChannelsOf<E>;
	input: z.ZodObject | ((channel: Channel) => z.ZodObject);
	execute: (
		tx: PoolClient,
		actor: Actor,
		op: OpOf<K>,
		options: ExecuteOptions,
	) => Promise<Outcome<R>>;
	summarize?: (written: Written[]) => string;
	/** 审计里有专门一类的操作（如删除外部资料）单记成那一类，不并进「维护人才数据」的汇总。 */
	auditAs?: "talent-remove";
};

export type MutateCommand<K extends WorkspaceOpKind, R = unknown> = CommandBase<
	K,
	"mutate",
	R
> & {
	guide: string | ((channel: Channel) => string);
	ambiguousDraft?: z.ZodObject;
};

export type GuardedCommand<
	K extends Exclude<CommandKind, WorkspaceOpKind>,
	R = unknown,
> = CommandBase<K, "destructive" | "admin", R>;

export type CommandCapability<K extends CommandKind> = K extends WorkspaceOpKind
	? MutateCommand<K>
	: K extends Exclude<CommandKind, WorkspaceOpKind>
		? GuardedCommand<K>
		: never;

export function defineCommand<K extends WorkspaceOpKind, R>(
	spec: MutateCommand<K, R>,
): MutateCommand<K, R>;
export function defineCommand<
	K extends Exclude<CommandKind, WorkspaceOpKind>,
	R,
>(spec: GuardedCommand<K, R>): GuardedCommand<K, R>;
export function defineCommand(spec: unknown) {
	return spec;
}
