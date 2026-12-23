import "@tanstack/react-start/server-only";
import type { CommandKind } from "#/kernel/workspace-ops";
import { findPeople, getPersonProfile, personPage } from "./people/queries";
import { POOL_COMMANDS } from "./pool/commands";
import { listAssignees, listCandidates, listFollowUps } from "./pool/queries";
import type { AnyQuery, CommandCapability } from "./registry";
import { discoverCatalog, searchTalent } from "./search/queries";
import {
	getSearchTurn,
	listRecentSearches,
	readPersonMatch,
} from "./search/turns";
import { SOURCING_COMMANDS } from "./sourcing/commands";
import { getSourcingList, listSourcingLists } from "./sourcing/queries";

export const COMMANDS = {
	...SOURCING_COMMANDS,
	...POOL_COMMANDS,
} satisfies { [K in CommandKind]: CommandCapability<K> };

/** 跨通道或需声明式人员审计的只读能力；顺序即助手与 MCP 的工具展示顺序。 */
export const QUERIES: readonly AnyQuery[] = [
	personPage,
	readPersonMatch,
	findPeople,
	getPersonProfile,
	searchTalent,
	discoverCatalog,
	listRecentSearches,
	getSearchTurn,
	listSourcingLists,
	getSourcingList,
	listCandidates,
	listFollowUps,
	listAssignees,
];
