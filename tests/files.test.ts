import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { digest, files } from "#/platform/storage/files";

test("并发写入同一内容均成功且落盘字节完整", async () => {
	const dir = await mkdtemp(join(tmpdir(), "talent-files-test-"));
	const previous = process.env.TALENT_FILES_DIR;
	process.env.TALENT_FILES_DIR = dir;
	try {
		const bytes = new TextEncoder().encode("synthetic-pdf-payload-for-race");
		const sha = digest(bytes);
		await Promise.all([files.put(sha, bytes), files.put(sha, bytes)]);
		assert.deepEqual(new Uint8Array(await files.get(sha)), bytes);
	} finally {
		if (previous === undefined) delete process.env.TALENT_FILES_DIR;
		else process.env.TALENT_FILES_DIR = previous;
		await rm(dir, { recursive: true, force: true });
	}
});
