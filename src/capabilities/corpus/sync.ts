import "@tanstack/react-start/server-only";
import { contactKeys } from "#/platform/db/identity-keys";
import { identityLock, phraseSharedLock, syncLock } from "#/platform/db/locks";
import { type Queryable, withTransaction } from "#/platform/db/transaction";
import type { SourceEmployee, SyncPart } from "./contract";
import {
	linkPhrases,
	pruneOrphanPhrases,
	REGISTERED_COLUMNS,
	type RegisteredRow,
	registeredLinks,
} from "./phrases";
import {
	build,
	type CompanyAliasRow,
	type CompanyResolver,
	type CompanyRow,
	type EmployeeRow,
	type ExperienceRow,
	type IndustryRow,
	type RecordRow,
	type ScaleRow,
	type StreamRow,
} from "./pipeline";
import type { Report } from "./report";
import { loadSource, type SourceConfig } from "./sources";

const ROWS_PER_STATEMENT = 5_000;

function* chunked<T>(rows: T[], size: number): Generator<T[]> {
	for (let start = 0; start < rows.length; start += size)
		yield rows.slice(start, start + size);
}

const BIO_COLUMNS =
	"name, education_level, education_rank, school, major, graduation_year, school_tier, overseas_educated, recruitment";
const JOB_COLUMNS =
	"emp_id, cur_dept, cur_title, cur_seq_l1, cur_seq_l2, cur_seq_l3, cur_level, cur_level_band, cur_level_rank, hire_date";
const EXPERIENCE_COLUMNS =
	"source_id, person_id, kind, unemployed, start_date, end_date, company, department, department_path, company_meta, title, seq_l1, seq_l2, seq_l3, level, description, months";
const excluded = (columns: string) =>
	columns
		.split(", ")
		.map((c) => `excluded.${c}`)
		.join(",");
const HRIS_SOURCE =
	"profile_source f on f.person_id=s.person_id and f.source_kind='hris'";

async function stageEmployees(client: Queryable, rows: EmployeeRow[]) {
	await client.query(
		`create temp table staged_person (
			emp_id text primary key, person_id text not null, linked_person_id text, cur_dept_path text not null,
			name text not null, education_level text not null, education_rank integer, school text not null,
			major text not null, graduation_year integer, school_tier text not null, overseas_educated boolean,
			recruitment text not null, cur_dept text not null, cur_title text not null, cur_seq_l1 text not null,
			cur_seq_l2 text not null, cur_seq_l3 text not null, cur_level text not null, cur_level_band text not null,
			cur_level_rank integer, hire_date date
		) on commit drop`,
	);
	for (const chunk of chunked(rows, ROWS_PER_STATEMENT))
		await client.query(
			`insert into staged_person(person_id, linked_person_id, cur_dept_path, ${BIO_COLUMNS}, ${JOB_COLUMNS})
			select coalesce(i.person_id,r.linked_person_id,gen_random_uuid()::text),r.linked_person_id,r.cur_dept_path,
				${BIO_COLUMNS}, ${JOB_COLUMNS}
			from jsonb_populate_recordset(null::staged_person,$1) r
			left join person_identity i on i.kind='emp_id' and i.value=r.emp_id`,
			[JSON.stringify(chunk)],
		);
	const duplicate = await client.query(
		"select 1 from staged_person group by person_id having count(*)>1 limit 1",
	);
	if (duplicate.rowCount)
		throw new Error("同一批人事数据中的多个工号关联了同一个人员编号");
	const occupied = await client.query(
		"select 1 from staged_person s join employment e using(person_id) where s.emp_id<>e.emp_id limit 1",
	);
	if (occupied.rowCount) throw new Error("关联的人员编号已绑定其他在职工号");
	const invalid =
		await client.query(`select 1 from staged_person s left join person p on p.person_id=s.linked_person_id
		where s.linked_person_id is not null and (p.person_id is null or s.person_id<>s.linked_person_id) limit 1`);
	if (invalid.rowCount)
		throw new Error("人事源的已确认人员关联无效或与现有工号冲突");
}

/** 在职的人各有一份人事资料：档案与任职组织写在资料上，任职信息与工号归这份资料。 */
async function reconcileEmployees(client: Queryable) {
	await client.query(
		`insert into person(person_id,is_employee) select person_id,true from staged_person
		 on conflict(person_id) do update set is_employee=true`,
	);
	await client.query(
		`insert into profile_source(person_id,source_kind,visibility,org_path,active,captured_day,${BIO_COLUMNS})
		 select person_id,'hris','org',cur_dept_path,true,(now() at time zone 'UTC')::date,${BIO_COLUMNS} from staged_person
		 on conflict(person_id) where source_kind='hris' do update set
			org_path=excluded.org_path,(${BIO_COLUMNS})=(${excluded(BIO_COLUMNS)})`,
	);
	await client.query(
		`insert into employment(person_id,source_id,${JOB_COLUMNS})
		 select s.person_id,f.id,${JOB_COLUMNS} from staged_person s join ${HRIS_SOURCE}
		 on conflict(person_id) do update set (${JOB_COLUMNS})=(${excluded(JOB_COLUMNS)})`,
	);
	await client.query(
		`insert into person_identity(source_id,person_id,kind,value)
		 select f.id,s.person_id,'emp_id',s.emp_id from staged_person s join ${HRIS_SOURCE} on conflict do nothing`,
	);
}

async function stageExperience(
	client: Queryable,
	rows: ExperienceRow[],
): Promise<void> {
	// including generated 复用正式表 content_key 表达式；including defaults 满足未写入解析列的 NOT NULL 约束；
	// 剔除 id 列，由正式表插入时统一分配。
	await client.query(
		"create temp table staged_experience (like experience including generated including defaults) on commit drop",
	);
	await client.query("alter table staged_experience drop column id");
	for (const chunk of chunked(rows, ROWS_PER_STATEMENT))
		await client.query(
			`insert into staged_experience (${EXPERIENCE_COLUMNS})
			 select f.id, s.person_id, r.kind, r.unemployed, r.start_date, r.end_date, r.company, r.department,
				r.department_path, r.company_meta, r.title, r.seq_l1, r.seq_l2, r.seq_l3, r.level, r.description, r.months
			 from unnest(
				$1::text[], $2::text[], $3::boolean[], $4::date[], $5::date[], $6::text[], $7::text[],
				$8::text[], $9::jsonb[], $10::text[], $11::text[], $12::text[], $13::text[],
				$14::text[], $15::text[], $16::int[]) r(emp_id, kind, unemployed, start_date, end_date, company, department, department_path,
				company_meta, title, seq_l1, seq_l2, seq_l3, level, description, months)
			 join staged_person s using(emp_id) join ${HRIS_SOURCE}`,
			[
				chunk.map((r) => r.emp_id),
				chunk.map((r) => r.kind),
				chunk.map((r) => r.unemployed),
				chunk.map((r) => r.start_date),
				chunk.map((r) => r.end_date),
				chunk.map((r) => r.company),
				chunk.map((r) => r.department),
				chunk.map((r) => r.department_path),
				chunk.map((r) => r.company_meta && JSON.stringify(r.company_meta)),
				chunk.map((r) => r.title),
				chunk.map((r) => r.seq_l1),
				chunk.map((r) => r.seq_l2),
				chunk.map((r) => r.seq_l3),
				chunk.map((r) => r.level),
				chunk.map((r) => r.description),
				chunk.map((r) => r.months),
			],
		);
}

/**
 * 只动人事资料名下的经历；离职者的人事资料整份删除，任职、工号与经历随之清掉，外部资料原样保留。
 * 只清理这次刚删掉人事资料、又没有别的资料的人，不扫全表。
 */
async function reconcileExperience(client: Queryable): Promise<{
	employeesGone: number;
	experienceGone: number;
	experienceNew: RegisteredRow[];
}> {
	const SAME = "s.source_id=e.source_id and s.content_key=e.content_key";
	const experienceGone = await client.query(
		`delete from experience e using profile_source f where f.id=e.source_id and f.source_kind='hris'
		 and not exists(select from staged_experience s where ${SAME})`,
	);
	await client.query(
		`update experience e set months = s.months from staged_experience s where ${SAME} and e.months <> s.months`,
	);
	const experienceNew = await client.query<RegisteredRow>(
		`insert into experience (${EXPERIENCE_COLUMNS})
		 select distinct on (s.source_id, s.content_key) ${EXPERIENCE_COLUMNS} from staged_experience s
		 where not exists (select 1 from experience e where ${SAME})
		 order by s.source_id, s.content_key
		 returning ${REGISTERED_COLUMNS.join(",")}`,
	);
	const { rows: gone } = await client.query<{ person_id: string }>(
		`delete from profile_source f where f.source_kind='hris'
		 and not exists(select from staged_person s where s.person_id=f.person_id)
		 returning f.person_id`,
	);
	await client.query(
		`update person p set is_employee=false where p.is_employee
		 and not exists(select from staged_person s where s.person_id=p.person_id)`,
	);
	await client.query(
		`delete from person p where p.person_id=any($1::text[]) and not p.is_employee
		 and not exists(select from profile_source s where s.person_id=p.person_id)`,
		[gone.map((row) => row.person_id)],
	);
	return {
		employeesGone: gone.length,
		experienceGone: experienceGone.rowCount ?? 0,
		experienceNew: experienceNew.rows,
	};
}

async function replaceRecords(
	client: Queryable,
	streams: StreamRow[],
	scale: ScaleRow[],
	records: RecordRow[],
): Promise<void> {
	await client.query("delete from employee_record");
	await client.query("delete from record_stream");
	await client.query("delete from scale");
	await client.query(
		`insert into record_stream (stream, kind, label, period, notes)
		 select * from unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[])`,
		[
			streams.map((r) => r.stream),
			streams.map((r) => r.kind),
			streams.map((r) => r.label),
			streams.map((r) => r.period),
			streams.map((r) => r.notes),
		],
	);
	await client.query(
		`insert into scale (stream, value, rank)
		 select * from unnest($1::text[], $2::text[], $3::int[])`,
		[
			scale.map((r) => r.stream),
			scale.map((r) => r.value),
			scale.map((r) => r.rank),
		],
	);
	for (const chunk of chunked(records, ROWS_PER_STATEMENT))
		await client.query(
			`insert into employee_record (person_id, stream, period_start, period_end, value)
			 select e.person_id,r.stream,r.start,r.finish,r.value from unnest($1::text[], $2::text[], $3::date[], $4::date[], $5::text[]) r(emp_id,stream,start,finish,value) join staged_person e using(emp_id)`,
			[
				chunk.map((r) => r.emp_id),
				chunk.map((r) => r.stream),
				chunk.map((r) => r.period_start),
				chunk.map((r) => r.period_end),
				chunk.map((r) => r.value),
			],
		);
}

// 数组列逐行以 JSONB 传入，避免 unnest 摊平二维数组。
async function replaceCompanies(
	client: Queryable,
	industries: IndustryRow[],
	companies: CompanyRow[],
	aliases: CompanyAliasRow[],
	resolve: CompanyResolver,
): Promise<void> {
	await client.query("delete from company_alias");
	await client.query("delete from company");
	await client.query("delete from industry");
	await client.query(
		`insert into industry (name, parent)
		 select * from unnest($1::text[], $2::text[])`,
		[industries.map((r) => r.name), industries.map((r) => r.parent)],
	);
	const texts = (column: string) =>
		`array(select jsonb_array_elements_text(r -> '${column}'))`;
	for (const chunk of chunked(companies, ROWS_PER_STATEMENT))
		await client.query(
			`insert into company (name, group_name, industries, main_industries, circles)
			 select r ->> 'name', r ->> 'group_name', ${texts("industries")},
				${texts("main_industries")}, ${texts("circles")}
			 from unnest($1::jsonb[]) as r`,
			[chunk.map((r) => JSON.stringify(r))],
		);
	// 库里已有的写法（含外部人才库的经历）按同一套规则补进来：经历与公司靠写法原样相等关联。
	const { rows: stored } = await client.query<{ company: string }>(
		`select distinct company from experience
		 where kind = 'external' and not unemployed and company <> ''`,
	);
	const byRawName = new Map(aliases.map((r) => [r.raw_name, r.company]));
	for (const { company: spelling } of stored) {
		const company = byRawName.has(spelling) ? undefined : resolve(spelling);
		if (company) byRawName.set(spelling, company);
	}
	for (const chunk of chunked([...byRawName], ROWS_PER_STATEMENT))
		await client.query(
			`insert into company_alias (raw_name, company)
			 select * from unnest($1::text[], $2::text[])`,
			[chunk.map(([raw]) => raw), chunk.map(([, company]) => company)],
		);
}

async function replaceHrisContacts(
	client: Queryable,
	profiles: SourceEmployee[],
) {
	await client.query(
		`delete from person_identity i using profile_source f
		 where f.id=i.source_id and f.source_kind='hris' and i.kind in ('phone','email')`,
	);
	for (const batch of chunked(
		profiles.filter((p) => p.phone || p.email),
		ROWS_PER_STATEMENT,
	)) {
		const keys = batch.flatMap((p) =>
			contactKeys({ phone: p.phone ?? "", email: p.email ?? "" }).map((k) => ({
				...k,
				emp_id: p.emp_id.trim(),
			})),
		);
		await client.query(
			`insert into person_identity(source_id,person_id,kind,value)
			select f.id,s.person_id,k.kind,k.value from jsonb_to_recordset($1) k(emp_id text,kind text,value text)
			join staged_person s using(emp_id) join ${HRIS_SOURCE} on conflict do nothing`,
			[JSON.stringify(keys)],
		);
	}
}

/**
 * 读源与切段校验都在事务之外；写入是一个事务，和另一次同步排队；
 * 动到人员时还和简历发布、招聘批次导入与资料删除排队，免得把刚挂上外部资料的离职者当成空的删掉。不挡解析与词表整理。
 * 新经历的登记文字同一事务里连好，同步完就搜得到；解析只在这之上补技能。
 */
export async function sync(
	sourceConfig: SourceConfig,
	report: Report,
	part: SyncPart,
	signal: AbortSignal,
): Promise<void> {
	report(`读取数据源 ${sourceConfig.name}…`);
	const source = await loadSource(sourceConfig);
	const data = await source.extract(report, part, signal);

	signal.throwIfAborted();
	report("");
	report("切段与校验…");
	const {
		employee,
		experience,
		streams,
		scale,
		records,
		industries,
		companies,
		companyAliases,
		resolveCompany,
	} = build(data, report, undefined, signal);

	signal.throwIfAborted();
	report("");
	report("写入…");
	const counts = await withTransaction(async (client) => {
		await syncLock(client);
		if (part !== "knowledge") {
			await identityLock(client);
			await phraseSharedLock(client);
		}
		let counts: Awaited<ReturnType<typeof reconcileExperience>> | undefined;
		if (part !== "knowledge") {
			await stageEmployees(client, employee);
			await reconcileEmployees(client);
			await stageExperience(client, experience);
			counts = await reconcileExperience(client);
			await replaceHrisContacts(client, data.employees);
			await replaceRecords(client, streams, scale, records);
		}
		if (part !== "people") {
			await client.query("delete from sequence_catalog");
			await client.query(
				`insert into sequence_catalog (seq_l1, seq_l2)
				 select * from unnest($1::text[], $2::text[])`,
				[
					data.sequences.map((row) => row.seq_l1.trim()),
					data.sequences.map((row) => row.seq_l2.trim()),
				],
			);
			await replaceCompanies(
				client,
				industries,
				companies,
				companyAliases,
				resolveCompany,
			);
		}
		if (counts)
			await linkPhrases(client, registeredLinks(counts.experienceNew));
		return counts;
	});
	if (part !== "knowledge") {
		signal.throwIfAborted();
		await pruneOrphanPhrases();
	}
	if (part !== "people") report(`  现行岗位序列 ${data.sequences.length} 对`);
	if (counts)
		report(
			`  人员 ${employee.length} 人，其中离开 ${counts.employeesGone} 人；` +
				`经历 ${experience.length} 段，新增 ${counts.experienceNew.length} 段、` +
				`离开 ${counts.experienceGone} 段`,
		);
}
