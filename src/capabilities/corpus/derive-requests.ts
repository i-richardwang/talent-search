import "@tanstack/react-start/server-only";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { Contacts } from "#/kernel/contact";
import { blindRedactor } from "#/kernel/redaction";
import { sqlParameters } from "#/kernel/sql";
import { profileModel } from "#/platform/ai/router";
import { pool } from "#/platform/db";
import { type CorpusClient, inTransaction } from "#/platform/db/corpus-session";
import { standardOf } from "./answer-standard";
import {
	DERIVE_KINDS,
	type DeriveKind,
	type DeriveStandard,
	deriveStandard,
	modelInput,
	pendingDerive,
} from "./derive-standard";
import { type DeriveInput, promptInput } from "./extract";

type InputText = Pick<DeriveInput, "title" | "company" | "description">;

function textSha(row: InputText) {
	const fields = [row.title, row.company, row.description];
	// 字段内若含「换行 + 字段名」，改用 JSON 数组保留边界，避免不同经历碰撞缓存键。
	const input = fields.some((value) => /\n(?:公司|描述)：/u.test(value))
		? JSON.stringify(fields)
		: promptInput(row);
	return createHash("sha256").update(input).digest("hex");
}

async function modelAnswers(
	client: CorpusClient,
	identity: string,
	schema: z.ZodType,
	hashes: string[],
) {
	const { rows } = await client.query<{ text_sha: string; payload: unknown }>(
		"select text_sha,payload from completion_cache where identity=$1 and text_sha=any($2::text[])",
		[identity, hashes],
	);
	const answers = new Map<string, unknown>();
	for (const row of rows) {
		const answer = schema.safeParse(row.payload);
		if (answer.success && storable(answer.data))
			answers.set(row.text_sha, answer.data);
	}
	return answers;
}
// 以 JSONB 数组序列化三字段再哈希，保留字段边界和换行。
export const inputKeySql =
	"encode(sha256(convert_to(jsonb_build_array(e.title,e.company,e.description)::text,'UTF8')),'hex')";

export async function prepareDeriveRequests(
	client: CorpusClient,
	standard: DeriveStandard,
) {
	await client.query(
		"delete from derive_request where standard <> all($1::text[])",
		[[standard.extract.standard, standard.align.standard]],
	);
	await client.query(
		`update derive_request q set experience_id=null from experience e
		 where q.experience_id=e.id and q.input_key<>${inputKeySql}`,
	);
	for (const kind of DERIVE_KINDS) {
		if (kind === "align" && !standard.tree.length) continue;
		const spec = standard[kind];
		const model = profileModel(kind);
		const { bind, values } = sqlParameters();
		const requestStandard = bind(spec.standard);
		const pending = pendingDerive(kind, standard, bind);
		// 原引用经历已删时，同输入仍在库中的经历可以接续既有请求。
		const { rows: missing } = await client.query<{ id: number; key: string }>(
			`select min(e.id) as id, ${inputKeySql} as key from experience e
			left join derive_request q on q.standard=${requestStandard} and q.input_key=${inputKeySql}
			where ${modelInput(kind, standard)} and q.experience_id is null
				and (${pending} or q.result is not null or q.failed)
			group by 2`,
			values,
		);
		for (let start = 0; start < missing.length; start += 500) {
			const batch = missing.slice(start, start + 500);
			const byId = new Map<number, unknown>();
			if (model) {
				const { rows } = await client.query<InputText & { id: number }>(
					"select id,title,company,description from experience where id=any($1::int[])",
					[batch.map((r) => r.id)],
				);
				const keys = rows.map((row) => ({ id: row.id, hash: textSha(row) }));
				const saved = await modelAnswers(
					client,
					standardOf(spec.system, spec.schema, model),
					spec.schema,
					keys.map((key) => key.hash),
				);
				for (const { id, hash } of keys) byId.set(id, saved.get(hash));
			}
			await client.query(
				`insert into derive_request (experience_id,standard,input_key,result)
				select r.id,$1,r.key,r.result from jsonb_to_recordset($2) r(id int,key text,result jsonb)
				on conflict (standard,input_key) do update set experience_id=excluded.experience_id where derive_request.experience_id is null`,
				[
					spec.standard,
					JSON.stringify(
						batch.map(({ id, key }) => ({ id, key, result: byId.get(id) })),
					),
				],
			);
		}
	}
	await client.query("delete from derive_request where experience_id is null");
}

export async function pendingInputs(
	client: CorpusClient,
	{
		kind,
		limit,
		part,
		parts,
	}: { kind: DeriveKind; limit: number; part: number; parts: number },
) {
	const standard = await deriveStandard(client);
	const spec = standard[kind];
	// 解析方属于不可见人名的一档：原文里出现的本人姓名、工号、人员编号与登记的联系方式先遮掉再交出。
	const { rows } = await client.query<
		InputText & {
			id: number;
			person_id: string;
			names: string[];
			emp_id: string | null;
			contacts: Partial<Contacts>[];
		}
	>(
		`select q.id,e.person_id,e.title,e.company,e.description,m.emp_id,
			array_remove(array[p.name] || array(select src.parsed->>'name' from profile_source src
				where src.person_id=e.person_id and src.parsed is not null), null) as names,
			coalesce((select jsonb_agg(src.parsed->'contacts') from profile_source src
				where src.person_id=e.person_id and src.parsed ? 'contacts'),'[]') as contacts
		from derive_request q join experience e on e.id=q.experience_id
		join person p on p.person_id=e.person_id
		left join employment m on m.person_id=e.person_id
		where q.standard=$1 and q.input_key=${inputKeySql} and q.result is null and not q.failed and q.id % $2=$3
		order by q.id limit $4`,
		[spec.standard, parts, part, limit],
	);
	return {
		personIds: rows.map((row) => row.person_id),
		instructions: spec.system,
		schema: z.toJSONSchema(spec.schema),
		standard: spec.standard,
		inputs: rows.map((row) => {
			const redact = blindRedactor({
				names: row.names,
				empId: row.emp_id,
				personId: row.person_id,
				contacts: row.contacts,
			});
			return {
				id: row.id,
				title: redact(row.title),
				company: redact(row.company),
				description: redact(row.description),
			};
		}),
	};
}

const id = z.int32().positive();
export function deriveAnswer<T extends z.ZodType>(result: T) {
	return z.union([
		z.strictObject({ id, result }),
		z.strictObject({ id, unable: z.literal(true) }),
	]);
}
const answerEnvelope = deriveAnswer(z.unknown());

type Receipt =
	| { index: number; status: "invalid" }
	| { id: number; status: "accepted" | "conflict" | "expired" | "invalid" };
type Result = { id: number; result: unknown; failed: boolean };

// Postgres JSONB 不允许孤立代理项或 \u0000。
function storable(value: unknown): boolean {
	if (typeof value === "string")
		return value.isWellFormed() && !value.includes("\u0000");
	if (value && typeof value === "object")
		return Object.values(value).every(storable);
	return true;
}

export async function saveResults(
	kind: DeriveKind,
	standard: string,
	results: unknown[],
	model?: string,
) {
	const client = await pool.connect();
	try {
		const saved = await inTransaction(client, async () => {
			// 持有 sequence_catalog 共享锁，防止同步替换序列目录与标准校验并发交错。
			await client.query("lock table sequence_catalog in share mode");
			const current = await deriveStandard(client);
			const spec = current[kind];
			const items = results.map((value, index): Receipt | Result => {
				const parsed = answerEnvelope.safeParse(value);
				if (!parsed.success) return { index, status: "invalid" };
				const { id } = parsed.data;
				if (standard !== spec.standard) return { id, status: "expired" };
				if ("unable" in parsed.data) return { id, result: null, failed: true };
				const checked = spec.schema.safeParse(parsed.data.result);
				if (!checked.success || !storable(checked.data))
					return { id, status: "invalid" };
				return { id, result: checked.data, failed: false };
			});
			const ids = items.flatMap((item) => ("result" in item ? [item.id] : []));
			const { rows } = await client.query<Result & InputText>(
				`select q.id,q.result,q.failed,e.title,e.company,e.description
		 from derive_request q join experience e on e.id=q.experience_id and q.input_key=${inputKeySql}
		 where q.standard=$1 and q.id=any($2::int[]) order by q.id for update of q`,
				[standard, ids],
			);
			const byId = new Map<number, Result>(rows.map((row) => [row.id, row]));
			const added: Result[] = [];
			const identity = model
				? standardOf(spec.system, spec.schema, model)
				: undefined;
			const hashes = new Map(
				identity ? rows.map((row) => [row.id, textSha(row)] as const) : [],
			);
			const cached = identity
				? await modelAnswers(client, identity, spec.schema, [
						...hashes.values(),
					])
				: new Map<string, unknown>();

			const receipts = items.map((item): Receipt => {
				if ("status" in item) return item;
				const { id } = item;
				const prior = byId.get(id);
				if (!prior) return { id, status: "expired" };
				if (prior.result === null && !prior.failed) {
					const hash = hashes.get(id);
					const saved = hash === undefined ? undefined : cached.get(hash);
					const answer =
						saved === undefined ? item : { id, result: saved, failed: false };
					byId.set(id, answer);
					added.push(answer);
					return {
						id,
						status:
							saved === undefined || isDeepStrictEqual(saved, item.result)
								? "accepted"
								: "conflict",
					};
				}
				const same =
					prior.failed === item.failed &&
					isDeepStrictEqual(prior.result, item.result);
				return { id, status: same ? "accepted" : "conflict" };
			});
			if (added.length) {
				await client.query(
					`update derive_request q set result=r.result, failed=r.failed
				from jsonb_to_recordset($1::jsonb) as r(id int,result jsonb,failed bool)
				where q.id=r.id`,
					[JSON.stringify(added)],
				);
			}
			return {
				receipts,
				added: added.length,
				identity,
				answers: added.flatMap(({ id, result }) => {
					const hash = hashes.get(id);
					return hash && result !== null ? [{ hash, payload: result }] : [];
				}),
			};
		});
		if (saved.identity && saved.answers.length > 0) {
			await client
				.query(
					`insert into completion_cache (identity,text_sha,payload)
				select $1,hash,payload from jsonb_to_recordset($2::jsonb) as a(hash text,payload jsonb)
				order by hash on conflict (identity,text_sha) do update set payload=excluded.payload
				where completion_cache.payload is distinct from excluded.payload`,
					[saved.identity, JSON.stringify(saved.answers)],
				)
				.catch(() => console.warn("解析回答已保存，写入缓存失败"));
		}
		return { receipts: saved.receipts, added: saved.added };
	} finally {
		client.release(client.getTransactionStatus() !== "I");
	}
}
