import "@tanstack/react-start/server-only";
import type { z } from "zod";
import type { Ability } from "#/kernel/auth";
import type { ModuleId } from "#/kernel/modules";
import type { TrustZone } from "#/kernel/trust-zones";
import type {
	CommandKind,
	OperationPreviewItem,
	OpOf,
	WorkspaceOpKind,
} from "#/kernel/workspace-ops";
import type { Actor } from "#/platform/auth/access";
import type { Facts, OpRefs } from "./facts";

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

export type AuditRule<I, O> = ViewPeopleAudit<O> | SearchAudit<I>;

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
	description: string | ((actor: Actor) => string);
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

/** batch：commitCommands 合记；transactional：领域事务内写；none：不记。 */
export const COMMAND_AUDITS = ["batch", "transactional", "none"] as const;
export type CommandAudit = (typeof COMMAND_AUDITS)[number];

type AuditOf<E extends Effect> = E extends "mutate"
	? CommandAudit
	: Exclude<CommandAudit, "batch">;

export type Verdict = Omit<OperationPreviewItem, "index" | "kind">;

export type Applied<R = unknown> = {
	status: "applied" | "skipped";
	message: string;
	people: readonly string[];
	listId?: string;
	label?: string;
	result: R;
};

export type Written = {
	kind: WorkspaceOpKind;
	people: readonly string[];
	label?: string;
};

type CommandBase<K extends CommandKind, E extends Effect, R> = {
	kind: K;
	label: string;
	module: ModuleId;
	ability: Ability;
	effect: E;
	channels: ChannelsOf<E>;
	audit: AuditOf<E>;
	input: z.ZodObject | ((channel: Channel) => z.ZodObject);
	commit: (actor: Actor, op: OpOf<K>) => Promise<Applied<R>>;
};

export type MutateCommand<K extends WorkspaceOpKind, R = unknown> = CommandBase<
	K,
	"mutate",
	R
> & {
	guide: string | ((channel: Channel) => string);
	ambiguousDraft?: z.ZodObject;
	refs?: (op: OpOf<K>, actor: Actor) => OpRefs;
	target: (facts: Facts, op: OpOf<K>) => string;
	/** 纯函数：只看预读事实，不访问数据库。 */
	plan: (actor: Actor, facts: Facts, op: OpOf<K>, target: string) => Verdict;
	summarize?: (written: Written[]) => string;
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
