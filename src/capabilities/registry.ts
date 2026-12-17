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
	/** 网页会话里的列表不单独记，外部令牌拿到非空名单前须先记。 */
	tokenOnly?: boolean;
};

export type SearchAudit<I> = { kind: "search"; title: (input: I) => string };

export type AuditRule<I, O> = ViewPeopleAudit<O> | SearchAudit<I>;

/** 声明式审计：执行器在返回结果前按顺序写完，写失败则整次请求失败。 */
export type AuditPolicy<I, O> = "none" | readonly AuditRule<I, O>[];

export type QueryCapability<
	S extends z.ZodObject = z.ZodObject,
	O = unknown,
> = {
	id: string;
	toolName?: string;
	module: CapabilityModule;
	ability?: Ability;
	/** 结果携带的数据等级：只有能承接这一等级的模型区域才可以拿到这个工具。 */
	privacy: TrustZone;
	channels: readonly Channel[];
	audit: AuditPolicy<z.output<S>, O>;
	/** 助手执行时给用户看的进度说法。 */
	activity?: string;
	/** 依赖的外部条件（例如模型端点）没备好时返回原因，此时任何入口都不投射这项能力。 */
	prerequisite?: () => string | null;
	/** 默认纯只读；设为 false 表示会留下可见记录（如新建搜索链），外部 MCP 不标为纯只读。 */
	readOnly?: boolean;
	/** 同一步里不与其他独占工具并行，例如搜索链只能逐轮追加。 */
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

/** 目录按擦除后的类型统一存放；入口直接执行某项能力时凭这个标记拿回结果类型。 */
export type TypedQuery<O> = AnyQuery & { readonly [OUTPUT]?: O };

/** 结果类型只从 run 推断，审计声明按它校验。 */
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

/** 删除与管理类命令在类型上就只能落在界面通道，不能经由助手或外部令牌表达。 */
export type ChannelsOf<E extends Effect> = E extends "mutate"
	? readonly Channel[]
	: readonly "ui"[];

/**
 * 命令的审计落点。batch：经 commitCommands 成功写入的项合记一条，界面逐条执行不另记；
 * transactional：领域服务在自己的事务里写，与业务改动同生同灭；none：不记。
 */
export const COMMAND_AUDITS = ["batch", "transactional", "none"] as const;
export type CommandAudit = (typeof COMMAND_AUDITS)[number];

/** 批量合记只发生在 commitCommands，而它只执行常规修改。 */
type AuditOf<E extends Effect> = E extends "mutate"
	? CommandAudit
	: Exclude<CommandAudit, "batch">;

export type Verdict = Omit<OperationPreviewItem, "index" | "kind">;

export type Applied<R = unknown> = {
	status: "applied" | "skipped";
	message: string;
	/** 本项实际写到的人，合入批量审计。 */
	people: readonly string[];
	listId?: string;
	label?: string;
	/** 领域服务的原始返回，界面逐条调用时原样交回。 */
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
	/** 整理助手遇到重名时可提议的草稿结构（缺人的同一项操作）。 */
	ambiguousDraft?: z.ZodObject;
	refs?: (op: OpOf<K>, actor: Actor) => OpRefs;
	target: (facts: Facts, op: OpOf<K>) => string;
	/** 纯函数：只看预读的事实给出预检结论，不访问数据库。 */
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
