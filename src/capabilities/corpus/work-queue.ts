import "@tanstack/react-start/server-only";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { Contacts } from "#/kernel/contact";
import { blindRedactor } from "#/kernel/redaction";
import { sqlParameters } from "#/kernel/sql";
import { recordPeople } from "#/platform/audit/audit";
import { pool } from "#/platform/db";
import {
	readConclusions,
	saveConclusions,
	storable,
} from "#/platform/db/conclusion";
import { withReadSnapshot } from "#/platform/db/snapshot";
import type { Queryable } from "#/platform/db/transaction";
import {
	type DeriveKind,
	deriveStandard,
	modelInput,
	pendingDerive,
	unanswered,
} from "./derive-standard";
import {
	agentJudge,
	modelJudge,
	openWords,
	type Question,
	type Submission,
	submitPlacement,
} from "./judgment";
import type { Report } from "./report";
import { GUIDE, reviewVersion } from "./review-guide";
import { PLACEMENT_SCHEMA } from "./vocabulary-rules";

/**
 * 语料待办：缺结论的经历输入（derive）与待判词（review）。结论只写进 conclusion 表，
 * 外部处理方经 MCP / HTTP 领题交卷，内置处理器在进程内领同一批题、逐条作答后直接写结论；
 * 只有外部读取写 derive-read 审计。
 */

export type CorpusQueueKind = DeriveKind | "review";

/** 内置处理器由智能体层提供、任务层注入；本层不调模型。 */
export type CorpusSolver = {
	/** 逐条作答并写结论，直到没有缺结论的输入或到截止时刻。 */
	derive: (kind: DeriveKind, report: Report, deadline: number) => Promise<void>;
	/** 判编号在 after 之后的一页待判词，交回接收的个数与这一页最后一个编号（没有更多时为 null）。 */
	review: (
		report: Report,
		page: { deadline: number; after: number; limit: number },
	) => Promise<{ answered: number; last: number | null }>;
};

const MAX_DERIVE_BATCH = 100;
export const DERIVE_BODY_BYTES = 512 * 1024;
export const REVIEW_BODY_BYTES = 64 * 1024;
const REVIEW_LIMIT_MAX = 100;
export const REVIEW_LIMIT_DEFAULT = 20;

const deriveKind = z.enum(["extract", "align"]);
/** 领题时给出的函数版本，交卷时原样带回。 */
const version = z.string().min(1).max(200);

export const deriveClaim = z
	.object({
		kind: deriveKind,
		limit: z.coerce.number().int().min(1).max(MAX_DERIVE_BATCH).default(20),
		part: z.coerce.number().int().nonnegative().default(0),
		parts: z.coerce.number().int().min(1).max(1024).default(1),
	})
	.refine((v) => v.part < v.parts);

export type DeriveClaim = z.output<typeof deriveClaim>;

const id = z.int32().positive();
function deriveAnswer<T extends z.ZodType>(result: T) {
	return z.union([
		z.strictObject({ id, result }),
		z.strictObject({ id, unable: z.literal(true) }),
	]);
}
const answerEnvelope = deriveAnswer(z.unknown());

function deriveSubmission<T extends z.ZodType>(answer: T) {
	return z.object({
		kind: deriveKind,
		standard: version,
		results: z.array(answer).min(1).max(MAX_DERIVE_BATCH),
	});
}

/** 单条结果格式错误时按项回执 invalid，不整批拒收。 */
export const deriveEnvelope = deriveSubmission(z.unknown());
export type DeriveEnvelope = z.output<typeof deriveEnvelope>;

export const reviewClaim = z.object({
	limit: z.int().min(1).max(REVIEW_LIMIT_MAX).optional(),
});

export const reviewSubmission = z.object({
	id: z.int32().positive(),
	guideIdentity: version,
	judge: z.string(),
	judgment: PLACEMENT_SCHEMA,
});

export const CORPUS_TOOLS = {
	derive_list: {
		description:
			"取一批待抽取能力（extract）或对齐序列（align）的外部经历。按返回的 instructions 与 schema 作答。inputs 为空表示当前这一类没有待办。多个处理方可约定同一 parts，各取不同的 part（从 0 开始）。",
		input: deriveClaim,
	},
	derive_submit: {
		description:
			"交回同一批的 kind、standard 和逐项结果，result 使用取任务时给出的回答格式。只有已尝试且确实无法处理的项才交 unable。逐项检查回执，invalid 可修正，expired 需重新取题，conflict 表示已有另一份结果。",
		input: deriveSubmission(deriveAnswer(z.record(z.string(), z.unknown()))),
	},
	review_list: {
		description:
			"取一批待判词及其人数、参考词和当批指南 guide。逐词按指南作答。words 为空表示当前没有待判词。",
		input: reviewClaim,
	},
	review_submit: {
		description:
			"交回一个词的判定。照抄取题时的 id 和 guideIdentity，judge 填判定方的短标识，judgment 按 guide 作答。收到 accepted 后由整理任务应用。invalid 可修正，taken 表示已有判定，missing 表示题目已失效。",
		input: reviewSubmission,
	},
} as const;

export type CorpusTool = keyof typeof CORPUS_TOOLS;

type Delivery = {
	/** 有新答案入库后立即安排下一轮应用；失败只记日志，不影响已接收的回执。 */
	onAccepted?: () => Promise<unknown>;
};

async function afterAccepted(onAccepted: Delivery["onAccepted"]) {
	if (!onAccepted) return;
	try {
		await onAccepted();
	} catch (error) {
		console.error("结果已保存，未能安排下一轮处理", error);
	}
}

type InputText = { title: string; company: string; description: string };

/**
 * 缺结论的输入各取一段经历作代表，编号就是这段经历的编号。
 * 解析方属于不可见人名的一档：原文里出现的本人姓名、工号、人员编号与登记的联系方式先遮掉再交出。
 */
async function pendingInputs(
	client: Queryable,
	{ kind, limit, part, parts }: DeriveClaim,
) {
	const standard = await deriveStandard(client);
	const spec = standard[kind];
	const { bind, values } = sqlParameters();
	const { rows } = await client.query<
		InputText & {
			id: number;
			key: string;
			person_id: string;
			names: string[];
			emp_id: string | null;
			contacts: Partial<Contacts>[];
		}
	>(
		`with due as (
			select min(e.id) as id from experience e
			where ${modelInput(kind, standard)} and ${pendingDerive(kind, standard, bind)}
				and ${unanswered(kind, standard, bind)}
			group by e.derive_input_key
			having min(e.id) % ${bind(parts)}::int = ${bind(part)}::int
			order by 1 limit ${bind(limit)}::int
		)
		select e.id,e.derive_input_key as key,e.person_id,e.title,e.company,e.description,m.emp_id,
			array(select distinct src.name from profile_source src where src.person_id=e.person_id) as names,
			coalesce((select jsonb_agg(src.contacts) from profile_source src
				where src.person_id=e.person_id and src.contacts is not null),'[]') as contacts
		from due join experience e on e.id=due.id
		left join employment m on m.person_id=e.person_id
		order by e.id`,
		values,
	);
	return {
		personIds: rows.map((row) => row.person_id),
		instructions: spec.system,
		schema: spec.schema,
		tree: standard.tree,
		standard: spec.version,
		inputs: rows.map((row) => {
			const redact = blindRedactor({
				names: row.names,
				empId: row.emp_id,
				personId: row.person_id,
				contacts: row.contacts,
			});
			return {
				id: row.id,
				key: row.key,
				source: {
					title: row.title,
					company: row.company,
					description: row.description,
				},
				title: redact(row.title),
				company: redact(row.company),
				description: redact(row.description),
			};
		}),
	};
}

/** 内置处理器领题：带上输入键和原文，作答后凭输入键直接写结论。 */
export async function claimDeriveInputs(kind: DeriveKind, limit: number) {
	const { personIds: _people, ...batch } = await withReadSnapshot(
		"all",
		(client) => pendingInputs(client, { kind, limit, part: 0, parts: 1 }),
	);
	return batch;
}

export type DeriveInputs = Awaited<ReturnType<typeof claimDeriveInputs>>;

/** 内置处理器交卷：output 为 null 记作未能作答；同一输入已有结论时保留先到的那份。 */
export async function saveDeriveAnswer(
	kind: DeriveKind,
	fnVersion: string,
	key: string,
	output: unknown,
	model: string,
) {
	if (output !== null && !storable(output))
		throw new Error("解析回答含有数据库存不下的字符");
	await saveConclusions(
		pool,
		kind,
		fnVersion,
		[{ inputKey: key, output }],
		model,
	);
}

/** 外部领题：只给编号与遮过的文字，并写读取审计。 */
export async function claimDeriveBatch(claim: DeriveClaim) {
	const batch = await withReadSnapshot("all", (client) =>
		pendingInputs(client, claim),
	);
	await recordPeople(pool, {
		action: "derive-read",
		personIds: batch.personIds,
	});
	return {
		instructions: batch.instructions,
		schema: z.toJSONSchema(batch.schema),
		standard: batch.standard,
		inputs: batch.inputs.map(({ id, title, company, description }) => ({
			id,
			title,
			company,
			description,
		})),
	};
}

export type DeriveBatch = Awaited<ReturnType<typeof claimDeriveBatch>>;

type Receipt =
	| { index: number; status: "invalid" }
	| { id: number; status: "accepted" | "conflict" | "expired" | "invalid" };
type Answer = { id: number; output: unknown };

/**
 * 外部交卷：版本对不上或经历已不在的回 expired；结论按输入键先到先得，
 * 同一输入交来不同的结果回 conflict。序列目录中途变了也不会写错：结论记在交卷所凭的那一版名下。
 */
export async function submitDeriveBatch(
	{ kind, standard, results }: DeriveEnvelope,
	{ onAccepted }: Delivery = {},
) {
	const current = await deriveStandard(pool);
	const spec = current[kind];
	const items = results.map((value, index): Receipt | Answer => {
		const parsed = answerEnvelope.safeParse(value);
		if (!parsed.success) return { index, status: "invalid" };
		const { id } = parsed.data;
		if (standard !== spec.version) return { id, status: "expired" };
		if ("unable" in parsed.data) return { id, output: null };
		const checked = spec.schema.safeParse(parsed.data.result);
		if (!checked.success || !storable(checked.data))
			return { id, status: "invalid" };
		return { id, output: checked.data };
	});
	const answers = items.filter((item): item is Answer => "output" in item);
	const { rows } = await pool.query<{ id: number; key: string }>(
		`select e.id, e.derive_input_key as key from experience e
		 where e.id=any($1::int[]) and ${modelInput(kind, current)}`,
		[answers.map(({ id }) => id)],
	);
	const keyOf = new Map(rows.map((row) => [row.id, row.key]));
	const keys = [...keyOf.values()];
	const before = await readConclusions(pool, kind, spec.version, keys);
	const first = new Map<string, unknown>();
	for (const { id, output } of answers) {
		const key = keyOf.get(id);
		if (key && !before.has(key) && !first.has(key)) first.set(key, output);
	}
	const added = await saveConclusions(
		pool,
		kind,
		spec.version,
		[...first].map(([inputKey, output]) => ({ inputKey, output })),
	);
	// 并发的另一批可能抢先写了同一输入，按库里胜出的那份回执。
	const stored =
		added.size === first.size
			? null
			: await readConclusions(pool, kind, spec.version, keys);
	const receipts = items.map((item): Receipt => {
		if ("status" in item) return item;
		const key = keyOf.get(item.id);
		if (!key) return { id: item.id, status: "expired" };
		const kept =
			before.get(key) ??
			stored?.get(key) ??
			(first.has(key) ? { output: first.get(key) } : undefined);
		return {
			id: item.id,
			status:
				kept && isDeepStrictEqual(kept.output, item.output)
					? "accepted"
					: "conflict",
		};
	});
	if (added.size) await afterAccepted(onAccepted);
	return { results: receipts };
}

export type DeriveReceipts = Awaited<ReturnType<typeof submitDeriveBatch>>;

export function reviewLimitOf(url: string): number {
	const raw = Number(new URL(url).searchParams.get("limit"));
	if (!Number.isInteger(raw) || raw <= 0) return REVIEW_LIMIT_DEFAULT;
	return Math.min(raw, REVIEW_LIMIT_MAX);
}

type PendingWord = Question & {
	id: number;
	guideIdentity: string;
	collectedAt: string;
};

export type ReviewBatch = {
	words: PendingWord[];
	guide: { identity: string; text: string };
};

export async function claimReviewBatch(
	limit = REVIEW_LIMIT_DEFAULT,
	after = 0,
): Promise<ReviewBatch> {
	const identity = reviewVersion();
	const rows = await openWords(pool, identity, limit, after);
	return {
		words: rows.map((one) => ({
			collectedAt: one.collectedAt.toISOString(),
			guideIdentity: one.fnVersion,
			id: one.id,
			near: one.near,
			people: one.people,
			word: one.word,
			writers: one.writers,
		})),
		guide: { identity, text: GUIDE },
	};
}

export type ReviewOutcome =
	| { ok: true; submission: Submission }
	| { ok: false; why: string };

/** 交回一个词的判定：当场按这个词和它的参考词核对领域规则，不合格的不入库，判定方可以改了再交。 */
export async function submitReviewItem(
	body: unknown,
	{ model, onAccepted }: Delivery & { model?: string } = {},
): Promise<ReviewOutcome> {
	if (typeof body !== "object" || body === null)
		return { ok: false, why: "这份判定不是 JSON" };
	const {
		guideIdentity: identity,
		id,
		judge,
		judgment,
	} = body as Record<string, unknown>;
	if (!Number.isInteger(id)) return { ok: false, why: "缺 id" };
	if (!version.safeParse(identity).success)
		return { ok: false, why: "缺 guideIdentity" };
	const name = model ? modelJudge(model) : agentJudge(judge);
	if (!name)
		return {
			ok: false,
			why: "judge 要是 1 到 40 个字母、数字、-、_ 或 .",
		};
	if (
		typeof judgment !== "object" ||
		judgment === null ||
		Array.isArray(judgment)
	)
		return { ok: false, why: "judgment 不是对象" };
	if (identity !== reviewVersion()) return { ok: true, submission: "missing" };
	const submission = await submitPlacement(
		pool,
		id as number,
		identity as string,
		name,
		judgment,
	);
	if (submission === "accepted") await afterAccepted(onAccepted);
	return { ok: true, submission };
}

export function reviewReceipt(result: ReviewOutcome) {
	if (!result.ok) return { status: "invalid" as const, error: result.why };
	switch (result.submission) {
		case "accepted":
			return { accepted: true as const };
		case "invalid":
			return {
				status: result.submission,
				error: "判定不符合当前词和参考词的指南",
			};
		case "missing":
			return {
				status: result.submission,
				error: "这个词不在队列里，或者判定标准已经更新",
			};
		case "taken":
			return { status: result.submission, error: "这个词已经有人判过了" };
	}
}

export type ReviewReceipt = ReturnType<typeof reviewReceipt>;
