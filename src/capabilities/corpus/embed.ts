import "@tanstack/react-start/server-only";
import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { embedFresh, embedSpace } from "#/platform/ai/embed";
import { db } from "#/platform/db";
import { embeddingCache } from "#/platform/db/schema";
import type { Report } from "./report";

// 单次嵌入请求上限，兼顾 CPU 端 bge-m3 吞吐与超时风险。
const BATCH = 32;

// 分批查缓存，避免单次读入数万条向量造成内存尖峰。
const LOOKUP = 500;

const PROGRESS_EVERY = 10;

function sha(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

async function cached(texts: string[]): Promise<Map<string, number[]>> {
	const space = embedSpace();
	const out = new Map<string, number[]>();
	for (let start = 0; start < texts.length; start += LOOKUP) {
		const part = texts.slice(start, start + LOOKUP);
		const bySha = new Map(part.map((text) => [sha(text), text]));
		const rows = await db
			.select({
				textSha: embeddingCache.textSha,
				embedding: embeddingCache.embedding,
			})
			.from(embeddingCache)
			.where(
				and(
					eq(embeddingCache.spaceId, space.spaceId),
					eq(embeddingCache.model, space.model),
					inArray(embeddingCache.textSha, [...bySha.keys()]),
				),
			);
		for (const row of rows) {
			const text = bySha.get(row.textSha);
			if (text !== undefined) out.set(text, row.embedding);
		}
	}
	return out;
}

// 并发写入只保留首份向量，并回读数据库存储精度。
async function store(fresh: [string, number[]][]) {
	const space = embedSpace();
	await db
		.insert(embeddingCache)
		.values(
			fresh.map(([text, embedding]) => ({
				spaceId: space.spaceId,
				model: space.model,
				textSha: sha(text),
				embedding,
			})),
		)
		.onConflictDoNothing();
	return cached(fresh.map(([text]) => text));
}

export async function embed(
	texts: string[],
	report: Report,
): Promise<number[][]> {
	const unique = [...new Set(texts)];
	const vectors = await cached(unique);
	const missing = unique.filter((text) => !vectors.has(text));
	for (let start = 0; start < missing.length; start += BATCH) {
		const chunk = missing.slice(start, start + BATCH);
		const embeddings = await embedFresh(chunk);
		const fresh: [string, number[]][] = [];
		for (const [index, text] of chunk.entries()) {
			const vector = embeddings[index];
			if (!vector) throw new Error(`嵌入端点漏掉了 ${text.slice(0, 40)}`);
			fresh.push([text, vector]);
		}
		for (const [text, vector] of await store(fresh)) vectors.set(text, vector);
		const done = start + chunk.length;
		if (done === missing.length || (start / BATCH) % PROGRESS_EVERY === 0)
			report(`  已嵌入 ${done}/${missing.length} 个新词`);
	}
	return texts.map((text) => {
		const vector = vectors.get(text);
		if (!vector) throw new Error(`没有拿到向量：${text.slice(0, 40)}`);
		return vector;
	});
}
