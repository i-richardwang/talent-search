import "@tanstack/react-start/server-only";
import type { SearchOutcome, SearchResult } from "#/kernel/search/result";
import type { Actor } from "#/platform/auth/access";
import { cardOf } from "../people/cards";

const EVIDENCE_SHOWN = 3;

/** 每段经历的 route 对助手与外部令牌的统一说明。 */
export const ROUTE_NOTE =
	"route 是命中在经历的哪一处：role 任职记录、title 岗位、skill 技能、description 简历原文、department 任职部门、company 公司名";

/** 检索结果交给助手与外部令牌时的样子：人员卡片加最多三段命中的经历。 */
export function peopleOf(outcome: SearchOutcome, actor: Actor, limit: number) {
	const results: SearchResult[] = outcome.results.slice(0, limit);
	return results.map((r) => ({
		...cardOf(r.person, { pool: actor.abilities["pool:read"] }),
		...("verification" in r ? { verification: r.verification } : {}),
		evidence:
			"evidence" in r
				? r.evidence.slice(0, EVIDENCE_SHOWN).map((e) => ({
						company: e.company,
						department: e.department,
						title: e.title,
						route: e.route,
						startDate: e.startDate,
						endDate: e.endDate,
						phrase: e.phrase,
						experienceId: e.experienceId,
						verdict: e.verdict,
						matchScore: e.matchScore,
						quote: e.quote,
						reason: e.reason,
					}))
				: [],
	}));
}
