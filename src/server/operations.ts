import "@tanstack/react-start/server-only";
import { ROUND_HAS_EVALUATION } from "#/db/schema";
import { withReadSnapshot } from "#/db/snapshot";
import { emptyStageCounts, type MemberStage } from "#/lib/sourcing-list";

export type OperationsOverview = {
	coverage: {
		totalPeople: number;
		employees: number;
		externalPeople: number;
		byRecruitment: Record<string, number>;
		withInterviews: number;
		withEvaluations: number;
	};
	outreach: {
		assignedOwners: number;
		contacted: number;
		dueFollow: number;
		byIntent: Record<string, number>;
	};
	funnel: {
		activeLists: number;
		totalMemberships: number;
		totalUniquePeople: number;
		membershipsByStage: Record<MemberStage, number>;
		uniquePeopleByStage: Record<MemberStage, number>;
	};
};

/** 在当前账号单一只读快照内实时汇总人才覆盖、触达跟进与进行中清单转化漏斗。 */
export function operationsOverview(
	user: string,
	today?: string,
): Promise<OperationsOverview> {
	return withReadSnapshot({ account: user }, async (c) => {
		const [summaryRes, recruitmentRes, intentRes, funnelTotalRes, stageRes] =
			await Promise.all([
				c.query<{
					totalPeople: number;
					employees: number;
					externalPeople: number;
					withInterviews: number;
					withEvaluations: number;
					assignedOwners: number;
					contacted: number;
					dueFollow: number;
				}>(
					`select
						count(*)::int as "totalPeople",
						count(*) filter (where p.talent_type = '在职员工')::int as employees,
						count(*) filter (where p.talent_type = '外部候选人')::int as "externalPeople",
						count(*) filter (where exists (
							select 1 from interview_process ip where ip.person_id = p.person_id
						))::int as "withInterviews",
						count(*) filter (where exists (
							select 1 from interview_process ip
							where ip.person_id = p.person_id
								and (
									ip.overall_score ~ '[^[:space:]]'
									or exists (
										select 1 from interview_round ir
										where ir.process_id = ip.id
											and ir.person_id = ip.person_id
											and (${ROUND_HAS_EVALUATION})
									)
								)
						))::int as "withEvaluations",
						count(*) filter (where p.talent_type = '外部候选人' and p.owner_id is not null)::int as "assignedOwners",
						count(*) filter (where p.talent_type = '外部候选人' and p.touch_intent <> '未触达')::int as contacted,
						count(*) filter (where p.talent_type = '外部候选人' and p.next_follow_up_at is not null and p.next_follow_up_at <= coalesce($1::date, current_date))::int as "dueFollow"
					from person_card p`,
					[today ?? null],
				),
				c.query<{ channel: string; n: number }>(
					`select coalesce(nullif(btrim(p.recruitment), ''), '未标注') as channel, count(*)::int as n
					from person_card p
					where p.talent_type = '外部候选人'
					group by 1
					order by n desc, channel asc`,
				),
				c.query<{ intent: string; n: number }>(
					`select p.touch_intent as intent, count(*)::int as n
					from person_card p
					where p.talent_type = '外部候选人'
					group by p.touch_intent
					order by n desc, p.touch_intent asc`,
				),
				c.query<{
					activeLists: number;
					totalMemberships: number;
					totalUniquePeople: number;
				}>(
					`select
						(select count(*)::int from sourcing_list where status = 'active') as "activeLists",
						count(*)::int as "totalMemberships",
						count(distinct m.person_id)::int as "totalUniquePeople"
					from sourcing_list_member m
					join sourcing_list l on l.id = m.list_id
					join person_card p on p.person_id = m.person_id
					where l.status = 'active'`,
				),
				c.query<{
					stage: MemberStage;
					memberships: number;
					uniquePeople: number;
				}>(
					`select
						m.stage,
						count(*)::int as memberships,
						count(distinct m.person_id)::int as "uniquePeople"
					from sourcing_list_member m
					join sourcing_list l on l.id = m.list_id
					join person_card p on p.person_id = m.person_id
					where l.status = 'active'
					group by m.stage`,
				),
			]);

		const summary = summaryRes.rows[0] ?? {
			totalPeople: 0,
			employees: 0,
			externalPeople: 0,
			withInterviews: 0,
			withEvaluations: 0,
			assignedOwners: 0,
			contacted: 0,
			dueFollow: 0,
		};
		const byRecruitment: Record<string, number> = {};
		for (const row of recruitmentRes.rows) byRecruitment[row.channel] = row.n;
		const byIntent: Record<string, number> = {};
		for (const row of intentRes.rows) byIntent[row.intent] = row.n;

		const funnelTotals = funnelTotalRes.rows[0] ?? {
			activeLists: 0,
			totalMemberships: 0,
			totalUniquePeople: 0,
		};
		const membershipsByStage = emptyStageCounts();
		const uniquePeopleByStage = emptyStageCounts();
		for (const row of stageRes.rows) {
			membershipsByStage[row.stage] = row.memberships;
			uniquePeopleByStage[row.stage] = row.uniquePeople;
		}

		return {
			coverage: {
				totalPeople: summary.totalPeople,
				employees: summary.employees,
				externalPeople: summary.externalPeople,
				byRecruitment,
				withInterviews: summary.withInterviews,
				withEvaluations: summary.withEvaluations,
			},
			outreach: {
				assignedOwners: summary.assignedOwners,
				contacted: summary.contacted,
				dueFollow: summary.dueFollow,
				byIntent,
			},
			funnel: {
				activeLists: funnelTotals.activeLists,
				totalMemberships: funnelTotals.totalMemberships,
				totalUniquePeople: funnelTotals.totalUniquePeople,
				membershipsByStage,
				uniquePeopleByStage,
			},
		};
	});
}
