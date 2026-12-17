import "@tanstack/react-start/server-only";
import { embedMany, InvalidResponseDataError } from "ai";
import { z } from "zod";
import { EMBED_DIM } from "#/platform/db/schema";
import { embeddingModel, profileConfigured, resolveEndpoint } from "./router";

export function embedConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
	return profileConfigured("embed", env);
}

/** 模型、权重或归一化策略变更时需更换 EMBED_SPACE_ID 以隔离缓存。 */
export function embedSpace(): { spaceId: string; model: string } {
	if (!embedConfigured())
		throw new Error(
			"嵌入端点未配置：需要 EMBED_BASE_URL、EMBED_MODEL 与 EMBED_SPACE_ID（见 .env.example）",
		);
	const { spaceId, model } = resolveEndpoint("embed");
	return { spaceId: spaceId as string, model: model as string };
}

const EMBEDDING_RESPONSE = z.object({
	data: z.array(
		z.object({
			index: z.int().nonnegative(),
			embedding: z.array(z.number()),
		}),
	),
});

/** 按原始响应体的 index 重排向量并校验完整性：AI SDK 按数组顺序返回而不校验 index 对应关系。 */
async function request(values: string[]): Promise<Map<string, number[]>> {
	const { responses } = await embedMany({
		model: embeddingModel().model,
		values,
		maxRetries: 0,
	}).catch((error) => {
		if (InvalidResponseDataError.isInstance(error))
			throw new Error("嵌入端点返回的向量数与请求不一致", { cause: error });
		throw error;
	});
	const out = new Map<string, number[]>();
	let offset = 0;
	for (const response of responses ?? [undefined]) {
		const parsed = EMBEDDING_RESPONSE.safeParse(response?.body);
		if (!parsed.success) throw new Error("嵌入端点响应缺少有效的索引与向量");
		// AI SDK 已校验批次向量数与输入数相等，因此只需验证索引无越界且无重复
		const batch = parsed.data.data;
		const seen = new Set<number>();
		for (const { index, embedding } of batch) {
			if (index >= batch.length || seen.has(index))
				throw new Error("嵌入端点返回了重复或越界的向量索引");
			seen.add(index);
			if (
				embedding.length !== EMBED_DIM ||
				embedding.some((value) => !Number.isFinite(value)) ||
				!embedding.some((value) => value !== 0)
			)
				throw new Error(
					`嵌入端点返回了无效向量：期望 ${EMBED_DIM} 个有限数值且范数非零`,
				);
			const text = values[offset + index];
			if (text !== undefined) out.set(text, embedding);
		}
		offset += batch.length;
	}
	return out;
}

export async function embedFresh(values: string[]): Promise<number[][]> {
	if (values.length === 0) return [];
	const vectors = await request(values);
	return values.map((text) => {
		const vector = vectors.get(text);
		if (!vector)
			throw new Error(`嵌入端点漏掉了一个文本：${text.slice(0, 40)}`);
		return vector;
	});
}
