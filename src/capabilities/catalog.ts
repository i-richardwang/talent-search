import "@tanstack/react-start/server-only";
import type { CommandKind } from "#/kernel/workspace-ops";
import { findPeople, getPersonProfile, personPage } from "./people/queries";
import { POOL_COMMANDS } from "./pool/commands";
import { listAssignees, listCandidates, listFollowUps } from "./pool/queries";
import type { AnyQuery, CommandCapability } from "./registry";
import { discoverCatalog, searchTalent } from "./search/queries";
import { getSearchTurn, listRecentSearches } from "./search/turns";
import { SOURCING_COMMANDS } from "./sourcing/commands";
import { getSourcingList, listSourcingLists } from "./sourcing/queries";

/** 编译期强制覆盖全部命令种类：新增命令只需在所属能力域声明一次并登记到这里。 */
export const COMMANDS = {
	...SOURCING_COMMANDS,
	...POOL_COMMANDS,
} satisfies { [K in CommandKind]: CommandCapability<K> };

/** 全部只读能力；带工具名的按此顺序投射为助手与 MCP 的工具，其余只在界面上用。 */
export const QUERIES: readonly AnyQuery[] = [
	personPage,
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
