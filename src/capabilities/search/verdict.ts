import "@tanstack/react-start/server-only";
import { createHash } from "node:crypto";
import { type SQL, sql } from "drizzle-orm";
import { ORG_SEPARATOR } from "#/kernel/org";
import type { SearchSpec } from "#/kernel/search/query";
import { ASSESS_RUBRIC } from "#/kernel/search/verification";
import { resolveEndpoint } from "#/platform/ai/router";

export function rubricFingerprint(rubric: string): string {
	return createHash("sha256").update(rubric).digest("hex").slice(0, 8);
}

const FINGERPRINT = rubricFingerprint(ASSESS_RUBRIC);

export function assessmentSpec(
	spec: SearchSpec,
	terms?: readonly string[] | null,
): SearchSpec {
	if (!terms?.length) return { conditions: spec.conditions };
	const assessmentMask = createHash("sha256")
		.update(JSON.stringify(terms.toSorted()))
		.digest("hex");
	return { conditions: spec.conditions, assessmentMask };
}

/** 规约文本、模型或思考开关一变，旧结论自动失配，无需手工升版本。 */
export function rubricVersion(spec?: SearchSpec): string {
	const { model = "", thinking } = resolveEndpoint("assess");
	const base = `assess-v6:${FINGERPRINT}:${model}:${thinking}`;
	return spec?.assessmentMask ? `${base}:mask:${spec.assessmentMask}` : base;
}

export function criterionKey(criterion: string): string {
	return createHash("sha256").update(criterion).digest("hex");
}

/**
 * 部门名不在路径上时，送审文字会在路径末段接上部门名；把它并入内容指纹，
 * 只让送审文字真变了的经历失配，其余已有核验结论继续复用。
 */
const EXTRA_DEPARTMENT: SQL = sql`case
	when e.kind = 'internal' and e.department_path <> '' and e.department <> ''
		and e.department <> all(string_to_array(e.department_path, ${ORG_SEPARATOR}))
	then E'\\x1f' || e.department else '' end`;

/**
 * 一段经历交给核验的内容指纹：登记字段、原文、抽取结论的版本或推断序列一变，旧结论自动失配。
 * 算的是入料，不是送审的那段字：改了段落的拼法或遮蔽规则它认不出，要作废旧结论得手工升 rubricVersion 里的版本号。
 */
export const SEGMENT_CONTENT: SQL = sql`md5(e.content_key || E'\\x1f' || coalesce(e.extract_applied, '') || E'\\x1f' || e.seq_inferred_l1 || E'\\x1f' || e.seq_inferred_l2 || ${EXTRA_DEPARTMENT})`;

/** 核验结论在结论表里的输入键：判据在前、经历内容指纹在后，一条判据名下的结论连成一段。 */
export function verdictKey(criterion: string, content: string): string {
	return `${criterionKey(criterion)}:${content}`;
}

export const verdictKeySql = (criterion: string): SQL =>
	sql`${verdictKey(criterion, "")}::text || ${SEGMENT_CONTENT}`;

/** 结论 v 是不是这条判据名下的。不写 like：行级安全下它不能走前缀索引，这两个比较可以。 */
export const underCriterion = (criterion: string): SQL =>
	sql`v.input_key ~>=~ ${verdictKey(criterion, "")} and v.input_key ~<~ ${`${criterionKey(criterion)};`}`;
