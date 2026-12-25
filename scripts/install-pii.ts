import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { piiDirectory, probePiiGuard } from "#/platform/ai/pii-guard";
import model from "./pii/model.json";

function uv(...args: string[]) {
	const result = spawnSync("uv", args, { stdio: "inherit" });
	if (result.error) throw new Error("安装本地识别模型需要 uv，请先安装 uv");
	if (result.status !== 0) throw new Error("安装本地识别环境失败");
}

const root = piiDirectory();
const venv = join(root, "venv");
uv("venv", "--allow-existing", "--python", "3.12", venv);
uv(
	"pip",
	"sync",
	"--only-binary",
	":all:",
	"--python",
	venv,
	fileURLToPath(new URL("./pii/requirements.txt", import.meta.url)),
);

const digest = (bytes: Uint8Array) =>
	createHash("sha256").update(bytes).digest("hex");
for (const [name, expected] of Object.entries(model.files)) {
	const file = join(root, model.revision, name);
	if ((await readFile(file).then(digest, () => "")) === expected) continue;
	console.log(`正在下载 AstrLink Guard ${name}`);
	const response = await fetch(
		`https://huggingface.co/QuantumNous/astrlink-guard/resolve/${model.revision}/${name}`,
		{ signal: AbortSignal.timeout(180_000) },
	);
	if (!response.ok)
		throw new Error(`${name} 下载失败（HTTP ${response.status}）`);
	const bytes = new Uint8Array(await response.arrayBuffer());
	if (digest(bytes) !== expected) throw new Error(`${name} 校验失败`);
	await mkdir(dirname(file), { recursive: true });
	const temporary = `${file}.${randomUUID()}.tmp`;
	await writeFile(temporary, bytes, { flag: "wx" });
	await rename(temporary, file);
}
if (!(await probePiiGuard())) throw new Error("本地识别模型加载失败");
console.log("本地个人信息识别已就绪（AstrLink Guard 0.1.3 INT8，CPU）");
