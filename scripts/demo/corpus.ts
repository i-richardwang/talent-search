import "@tanstack/react-start/server-only";
import type { PoolClient } from "pg";
import { phrasePlan } from "#/capabilities/corpus/derive";
import { deriveStandard } from "#/capabilities/corpus/derive-standard";
import { phraseContentSql, prunePhrases } from "#/capabilities/corpus/phrases";
import { type Table, validate } from "#/capabilities/corpus/vocabulary-rules";
import {
	adjudicateImport,
	classifyImport,
	type ImportRow,
} from "#/capabilities/ingestion/publish";
import { recruitingBatch } from "#/capabilities/ingestion/recruiting-contract";
import { importRecruitingBatch } from "#/capabilities/ingestion/recruiting-import";
import { appendTouch } from "#/capabilities/pool/person-touches";
import { highestEducation } from "#/kernel/education";
import type { Route } from "#/kernel/experience";
import type { Resume } from "#/kernel/resume";
import { corpusTransaction } from "#/platform/db/corpus-session";
import { SHORT_ROUTES } from "#/platform/db/schema";
import { digest, files } from "#/platform/storage/files";
import type { resumePdfs } from "./pdf";
import {
	type AccountKey,
	batchCandidates,
	candidates,
	contacts,
	demoRanges,
	employeeHistory,
	employeeReadings,
	pendingImports,
	type RangeKey,
	resumeFor,
	touches,
	vocabulary,
} from "./scenarios";

async function publishRecruitingCandidates(
	people: Map<string, string>,
	actorId: string,
	asOf: string,
) {
	const batch = recruitingBatch(
		{
			source: "demo-ats",
			candidates: batchCandidates.map((c) => {
				const top = highestEducation(c.educations);

				return {
					candidate_id: c.candidateId,
					visibility: demoRanges[c.range].visibility,
					org_path: demoRanges[c.range].orgPath,
					name: c.name,
					recruitment: c.recruitment,
					education_level: top?.education ?? "",
					school: top?.school ?? "",
					major: top?.major ?? "",
					graduation_year: top?.graduationYear ?? null,
					school_tier: top?.schoolTier ?? "",
					overseas_educated: top?.overseas ?? null,
					...contacts(c.number),
				};
			}),
			educations: batchCandidates.flatMap((c) =>
				c.educations.map((ed) => ({
					candidate_id: c.candidateId,
					school: ed.school,
					major: ed.major,
					education_level: ed.education,
					school_tier: ed.schoolTier,
					overseas_educated: ed.overseas,
					start_date: ed.start,
					end_date: ed.end,
					graduation_year: ed.graduationYear,
				})),
			),
			experiences: batchCandidates.flatMap((c) =>
				c.jobs.map((j) => ({
					candidate_id: c.candidateId,
					type: j.type,
					company: j.company,
					title: j.title,
					start_date: j.start,
					end_date: j.end,
					description: j.description,
				})),
			),
			interviews: batchCandidates.flatMap((c) =>
				(c.interviews ?? []).map(
					({ rounds: _, evaluation_missing = false, ...process }) => ({
						...process,
						candidate_id: c.candidateId,
						evaluation_missing,
					}),
				),
			),
			interview_rounds: batchCandidates.flatMap((c) =>
				(c.interviews ?? []).flatMap((process) =>
					process.rounds.map((round) => ({
						...round,
						process_id: process.process_id,
					})),
				),
			),
		},
		asOf,
	);
	const imported = await importRecruitingBatch(batch, {
		actorId,
		batchLabel: "IBG 算法外部招聘批次",
	});
	for (const c of batchCandidates) {
		const id = imported.people.get(c.candidateId);
		if (!id) throw new Error(`批量导入未返回候选人：${c.name}`);
		if (people.has(c.name)) throw new Error(`剧本人员标识重复：${c.name}`);
		people.set(c.name, id);
	}
}

export async function publishDemoCorpus(
	userId: (key: AccountKey) => string,
	people: Map<string, string>,
	pdf: ReturnType<typeof resumePdfs>,
	day: (offset: number) => string,
) {
	async function withImport<T>(
		input: {
			resume: Resume;
			label: string;
			owner: AccountKey;
			range: RangeKey;
			filename: string;
			daysAgo: number;
		},
		processImport: (c: PoolClient, row: ImportRow) => Promise<T>,
	) {
		const bytes = await pdf(input.resume, input.label);
		const sha = digest(bytes);
		const capture = day(-input.daysAgo);
		const owner = userId(input.owner);
		const range = demoRanges[input.range];
		return corpusTransaction(async (c) => {
			await files.put(sha, bytes);
			const added = await c.query<{ id: string }>(
				`insert into resume_file(sha256,size_bytes) values($1,$2)
				on conflict(sha256) do nothing returning id`,
				[sha, bytes.byteLength],
			);
			const file =
				added.rows[0] ??
				(
					await c.query<{ id: string }>(
						"select id from resume_file where sha256=$1",
						[sha],
					)
				).rows[0];
			if (!file) throw new Error("未登记简历原件");
			const task = (
				await c.query<{ id: string; created_at: Date }>(
					`insert into resume_import (visibility,org_path,owner_id,file_id,filename,status,created_at)
				values ($1,$2,$3,$4,$5,'processing',$6::date) returning id,created_at`,
					[
						range.visibility,
						range.orgPath,
						owner,
						file.id,
						input.filename,
						capture,
					],
				)
			).rows[0];
			if (!task) throw new Error("未创建简历导入任务");
			return processImport(c, {
				id: task.id,
				owner_id: owner,
				visibility: range.visibility,
				org_path: range.orgPath,
				file_id: file.id,
				target_person_id: null,
				created_at: task.created_at,
				day: capture,
				draft: null,
				touch: null,
			});
		});
	}

	async function publishVersion(
		candidate: (typeof candidates)[number],
		resume: Resume,
		label: string,
		range: RangeKey,
		daysAgo: number,
		person: string | undefined,
	) {
		return withImport(
			{
				resume,
				label,
				owner: candidate.uploader ?? "admin",
				range,
				filename: `${candidate.name}_${label}.pdf`,
				daysAgo,
			},
			async (c, row) => {
				const published = person
					? await adjudicateImport(c, row, {
							action: "link",
							personId: person,
							draft: resume,
						})
					: await classifyImport(c, row, resume);
				const result = (
					await c.query<{ person_id: string }>(
						"select person_id from resume_import where id=$1",
						[row.id],
					)
				).rows[0];
				if (!published || !result?.person_id)
					throw new Error(`未发布 ${candidate.name} 的${label}简历`);
				return result.person_id;
			},
		);
	}

	for (const candidate of candidates) {
		if (people.has(candidate.name))
			throw new Error(`剧本人员标识重复：${candidate.name}`);
		const versions = candidate.previous
			? [candidate.previous, candidate.current]
			: [candidate.current];
		let person: string | undefined;
		for (const version of versions) {
			const label = version === candidate.previous ? "历史版本" : "最新版本";
			person = await publishVersion(
				candidate,
				resumeFor(candidate, version),
				label,
				candidate.range,
				version.daysAgo,
				person,
			);
		}
		if (!person) throw new Error(`候选人 ${candidate.name} 无简历`);
		if (candidate.alsoIn)
			await publishVersion(
				candidate,
				resumeFor(candidate, candidate.current),
				"最新版本",
				candidate.alsoIn,
				candidate.current.daysAgo,
				person,
			);
		people.set(candidate.name, person);
	}

	await publishRecruitingCandidates(people, userId("admin"), day(0));

	for (const touch of touches)
		await corpusTransaction(async (c) => {
			const person = people.get(touch.name);
			if (
				!person ||
				!(await appendTouch(c, userId(touch.author), person, {
					touched: day(-touch.daysAgo),
					intent: touch.intent,
					nextFollowUp: touch.due === null ? null : day(touch.due),
					notes: touch.notes,
				}))
			)
				throw new Error(`未登记 ${touch.name} 的联系记录`);
		});

	for (const pending of pendingImports) {
		await withImport(
			{
				...pending,
				label: pending.failure ? "扫描件样例" : "待核对",
				daysAgo: 0,
			},
			async (c, row) => {
				if (pending.failure) {
					await c.query(
						"update resume_import set status='failed',message=$2 where id=$1",
						[row.id, pending.failure],
					);
				} else if (await classifyImport(c, row, pending.resume)) {
					throw new Error(`待核对简历意外入库：${pending.filename}`);
				}
			},
		);
	}

	return corpusTransaction(async (c) => {
		const employee = people.get(employeeHistory.empId);
		if (!employee) throw new Error("合成样例缺少历史联系对应的员工");
		// 模拟入职前历史联系流水：该员工当前在职，无法通过 appendTouch 登记，需直接写表
		for (const entry of employeeHistory.entries) {
			await c.query(
				`insert into person_touch (person_id,author_id,touched_at,intent,next_follow_up_at,notes,created_at)
				values ($1,$2,$3,$4,$5,$6,$3::date)`,
				[
					employee,
					userId(entry.author),
					entry.touched,
					entry.intent,
					entry.nextFollowUp,
					entry.notes,
				],
			);
		}
		return seedDerived(c, people);
	});
}

async function seedDerived(c: PoolClient, people: Map<string, string>) {
	const standard = await deriveStandard(c);
	const tree = new Set(standard.tree.map((pair) => pair.join(">")));
	const key = (person: string, company: string, title: string) =>
		JSON.stringify([person, company, title]);
	type Reading = (typeof employeeReadings)[number][3];
	const jobs = new Map<string, Reading>();
	const add = (
		person: string,
		company: string,
		title: string,
		result: Reading,
	) => {
		const id = people.get(person);
		if (!id) throw new Error(`未找到剧本人员 ${person}`);
		const jobKey = key(id, company, title);
		if (jobs.has(jobKey))
			throw new Error(`重复配置经历解析：${person} / ${company} / ${title}`);
		jobs.set(jobKey, result);
	};
	for (const candidate of candidates)
		for (const job of candidate.current.jobs)
			add(candidate.name, job.company, job.title, job);
	for (const candidate of batchCandidates)
		for (const job of candidate.jobs)
			add(candidate.name, job.company, job.title, job);
	for (const [employee, company, title, result] of employeeReadings)
		add(employee, company, title, result);
	const { rows } = await c.query<{
		id: number;
		person_id: string;
		kind: "internal" | "external";
		unemployed: boolean;
		company: string;
		title: string;
		description: string;
		seq_l1: string;
		seq_l2: string;
		seq_l3: string;
	}>(
		"select id,person_id,kind,unemployed,company,title,description,seq_l1,seq_l2,seq_l3 from experience order by id",
	);

	const batch: Parameters<typeof phrasePlan>[0] = [];
	const inferred: [number, string, string][] = [];
	// 同一段经历可能同时写在一个人的几份资料里，各行用同一份解析结果。
	const written = new Set<string>();
	for (const row of rows) {
		if (row.kind !== "external" || row.unemployed) {
			batch.push({ row, extraction: { status: "skipped" } });
			inferred.push([row.id, "", ""]);
			continue;
		}
		const rowKey = key(row.person_id, row.company, row.title);
		const job = jobs.get(rowKey);
		if (!job)
			throw new Error(`缺少合成经历的解析结果：${row.company} / ${row.title}`);
		written.add(rowKey);
		if (!tree.has(job.sequence.join(">")))
			throw new Error(`合成简历序列不在目录中：${job.sequence.join(">")}`);
		batch.push({
			row,
			extraction: { status: "done", value: { items: job.skills } },
		});
		inferred.push([row.id, ...job.sequence]);
	}
	if (written.size < jobs.size) throw new Error("部分合成经历未能写入解析结果");

	const { texts, links } = phrasePlan(batch);
	await c.query(
		"insert into phrase(text) select * from unnest($1::text[]) on conflict(text_key) do nothing",
		[texts],
	);
	await c.query(
		"delete from experience_phrase where experience_id=any($1::int[])",
		[rows.map((row) => row.id)],
	);
	await c.query(
		`insert into experience_phrase (experience_id,route,phrase_id,engagement)
		select l.experience_id,l.route,p.id,l.engagement
		from unnest($1::int[],$2::text[],$3::text[],$4::text[])
			as l(experience_id,route,text,engagement)
		join phrase p on p.text_key=md5(l.text)
		on conflict do nothing`,
		[
			links.map((link) => link.experienceId),
			links.map((link) => link.route),
			links.map((link) => link.text),
			links.map((link) => link.engagement),
		],
	);
	await c.query(
		`update experience e
		set seq_inferred_l1=r.l1,seq_inferred_l2=r.l2,extract_version=$4,align_version=$5,
			extract_prompt_hash=$6,align_prompt_hash=$7,align_catalog_hash=$8,extract_content_hash=${phraseContentSql}
		from unnest($1::int[],$2::text[],$3::text[]) as r(id,l1,l2)
		where e.id=r.id`,
		[
			inferred.map(([id]) => id),
			inferred.map(([, l1]) => l1),
			inferred.map(([, , l2]) => l2),
			standard.extract.version,
			standard.align.version,
			standard.extract.promptHash,
			standard.align.promptHash,
			standard.catalogHash,
		],
	);
	await prunePhrases(c);

	const shortRoutes: ReadonlySet<Route> = new Set(SHORT_ROUTES);
	const terms: Table = new Map();
	const reviewedAt = new Date();
	const decision = (
		canonical: string,
		parent: string | null = null,
		excluded = false,
	) => ({ canonical, parent, excluded, aliasSentBack: false, reviewedAt });
	for (const link of links)
		if (shortRoutes.has(link.route)) terms.set(link.text, decision(link.text));
	for (const [parent, children] of Object.entries(vocabulary.groups)) {
		if (!terms.has(parent)) terms.set(parent, decision(parent));
		for (const child of children) {
			const existing = terms.get(child);
			if (existing?.parent)
				throw new Error(`词表归属重复配置：${child} -> ${parent}`);
			terms.set(child, { ...(existing ?? decision(child)), parent });
		}
	}
	for (const [alias, word] of Object.entries(vocabulary.aliases))
		terms.set(alias, decision(word));
	for (const word of vocabulary.excluded)
		terms.set(word, decision(word, null, true));
	validate(terms);
	await c.query(
		`insert into term(word,canonical,parent,excluded,reviewed_at)
		select *,$5 from unnest($1::text[],$2::text[],$3::text[],$4::bool[])`,
		[
			[...terms.keys()],
			[...terms.values()].map((t) => t.canonical),
			[...terms.values()].map((t) => t.parent),
			[...terms.values()].map((t) => t.excluded),
			reviewedAt,
		],
	);
	return { processed: rows.length, terms: terms.size };
}
