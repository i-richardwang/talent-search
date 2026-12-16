import "@tanstack/react-start/server-only";
import type { Touch } from "#/ingestion/touch";
import type { Ability } from "#/lib/auth";
import { type PersonRole, roleLine } from "#/lib/person-status";
import type {
	ListStatus,
	ListVisibility,
	MemberStage,
} from "#/lib/sourcing-list";
import type {
	OperationPreviewItem,
	PreviewDiffEntry,
	WorkspaceOp,
	WorkspaceOpKind,
} from "#/lib/workspace-ops";
import { type Actor, DENIED_REASON } from "../access";

export type GuideMode = "mcp" | "copilot";

export type PersonFact = PersonRole & {
	personId: string;
	name: string;
	ownerId: string | null;
	ownerName: string;
	ownerProtected: boolean;
	touchIntent: string | null;
	nextFollowUpAt: string | null;
	contactable: boolean;
};

export type ListFact = {
	id: string;
	name: string;
	brief: string;
	status: ListStatus;
	visibility: ListVisibility;
	orgPath: string | null;
	isOwner: boolean;
	canEditMembers: boolean;
	canRemoveMembers: boolean;
};

export type MemberFact = { stage: MemberStage; note: string };

export type Facts = {
	people: Map<string, PersonFact>;
	lists: Map<string, ListFact>;
	members: Map<string, MemberFact>;
	touches: Map<number, { personId: string; touch: Touch } | null>;
	orgs: Map<string, boolean>;
	assignees: Map<string, string>;
	targetVisible: Map<string, Set<string>>;
};

export type Verdict = Omit<OperationPreviewItem, "index" | "kind">;

export type Applied = {
	status: "applied" | "skipped";
	message: string;
	people: string[];
	listId?: string;
	label?: string;
};

export type Written = {
	kind: WorkspaceOpKind;
	people: string[];
	label?: string;
};

export type OpRefs = {
	people?: readonly string[];
	lists?: readonly string[];
	touches?: readonly number[];
	orgs?: readonly string[];
	assignee?: { userId: string; people: readonly string[] } | null;
};

export type OpOf<K extends WorkspaceOpKind> = Extract<WorkspaceOp, { kind: K }>;

export type OpHandler<K extends WorkspaceOpKind> = {
	ability?: Ability;
	guide: string | ((mode: GuideMode) => string);
	refs?: (op: OpOf<K>, actor: Actor) => OpRefs;
	preview: (actor: Actor, facts: Facts, op: OpOf<K>) => Verdict;
	apply: (actor: Actor, op: OpOf<K>) => Promise<Applied>;
	summarize?: (written: Written[]) => string;
};

export const memberKey = (list: string, person: string) =>
	`${list}\u0000${person}`;

export const blocked = (target: string, reason: string): Verdict => ({
	status: "blocked",
	target,
	diff: [],
	reason,
});

export const change = (
	field: string,
	before: string | null | undefined,
	after: string | null | undefined,
): PreviewDiffEntry[] =>
	(before ?? null) === (after ?? null)
		? []
		: [{ field, before: before ?? null, after: after ?? null }];

export const personLabel = (p: PersonFact) => {
	const role = roleLine(p);
	return role ? `${p.name}（${role}）` : p.name;
};

export const protectedOwnerWarning = (owner: string) =>
	`${owner} 正处于近期跟进保护期，确认已和对方沟通后再接管`;

export function demand(actor: Actor, ability: Ability) {
	if (!actor.abilities[ability]) throw new Error(DENIED_REASON[ability]);
}
