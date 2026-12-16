import "@tanstack/react-start/server-only";
import type { CommandKind } from "#/kernel/workspace-ops";
import { findPeople, getPersonProfile } from "./people/queries";
import { POOL_COMMANDS } from "./pool/commands";
import { listAssignees, listCandidates, listFollowUps } from "./pool/queries";
import type { AnyQuery, CommandCapability } from "./registry";
import { searchTalent } from "./search/queries";
import { getSearchTurn, listRecentSearches } from "./search/turns";
import { SOURCING_COMMANDS } from "./sourcing/commands";
import { getSourcingList, listSourcingLists } from "./sourcing/queries";

/** 编译期强制覆盖全部命令种类：新增命令只需在所属能力域声明一次并登记到这里。 */
export const COMMANDS = {
	...SOURCING_COMMANDS,
	...POOL_COMMANDS,
} satisfies { [K in CommandKind]: CommandCapability<K> };

/** 工作台只读能力，按此顺序投射为助手与 MCP 的工具。 */
export const QUERIES: readonly AnyQuery[] = [
	findPeople,
	getPersonProfile,
	searchTalent,
	listRecentSearches,
	getSearchTurn,
	listSourcingLists,
	getSourcingList,
	listCandidates,
	listFollowUps,
	listAssignees,
];
