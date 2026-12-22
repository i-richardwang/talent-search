/** 生产入口：托管 dist/client 静态产物并将动态请求转发给 dist/server/server.js。 */
import { stat } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

type BunFile = Blob & { readonly type: string; readonly size: number };
type BunServer = {
	readonly port: number;
	readonly hostname: string;
	requestIP(request: Request): { address: string } | null;
	stop(closeActiveConnections?: boolean): Promise<void>;
};
type BunRuntime = {
	file(path: string): BunFile;
	serve(options: {
		port: number;
		hostname: string;
		idleTimeout: number;
		fetch(request: Request, server: BunServer): Response | Promise<Response>;
	}): BunServer;
};

const maybeBun = (globalThis as { Bun?: BunRuntime }).Bun;
if (!maybeBun) throw new Error("生产入口需要通过 Bun 运行");
const bun: BunRuntime = maybeBun;

const dist = new URL("../dist/", import.meta.url);
const serverEntry = new URL("server/server.js", dist);
let app: { fetch(request: Request): Response | Promise<Response> };
try {
	const mod = (await import(serverEntry.href)) as {
		default: { fetch(request: Request): Response | Promise<Response> };
	};
	app = mod.default;
} catch (cause) {
	throw new Error(
		"未找到构建产物 dist/server/server.js，请先运行 bun run build",
		{ cause },
	);
}

const clientRoot = fileURLToPath(new URL("client", dist));
const clientPrefix = clientRoot.endsWith(sep)
	? clientRoot
	: `${clientRoot}${sep}`;
const trustProxy = process.env.TRUST_PROXY === "true";

async function staticResponse(request: Request): Promise<Response | null> {
	if (request.method !== "GET" && request.method !== "HEAD") return null;
	const pathname = URL.parse(request.url)?.pathname;
	if (!pathname || pathname === "/") return null;
	let decoded: string;
	try {
		decoded = decodeURIComponent(pathname);
	} catch {
		return null;
	}
	if (decoded.includes("\0")) return null;
	const candidate = resolve(clientRoot, decoded.slice(1));
	if (!candidate.startsWith(clientPrefix)) return null;
	try {
		const info = await stat(candidate);
		if (!info.isFile()) return null;
	} catch {
		return null;
	}
	const file = bun.file(candidate);
	const headers = new Headers({
		"cache-control": decoded.startsWith("/assets/")
			? "public, max-age=31536000, immutable"
			: "public, max-age=0, must-revalidate",
		"content-length": String(file.size),
		"content-type": decoded.endsWith(".webmanifest")
			? "application/manifest+json; charset=utf-8"
			: file.type || "application/octet-stream",
	});
	return request.method === "HEAD"
		? new Response(null, { status: 200, headers })
		: new Response(file, { status: 200, headers });
}

const port = Number(process.env.PORT) || 3100;
const hostname = process.env.HOST?.trim() || "0.0.0.0";

const server = bun.serve({
	port,
	hostname,
	// 一次 AI 检索或流式回复可能静默超过默认 10 秒；255 秒是 Bun 允许上限。
	idleTimeout: 255,
	async fetch(request, srv) {
		const asset = await staticResponse(request);
		if (asset) return asset;
		// 未声明前置可信代理时，来源地址只认连接本身，不认请求自带的转发头。
		if (!trustProxy) {
			const ip = srv.requestIP(request)?.address;
			if (ip) request.headers.set("x-forwarded-for", ip);
			else request.headers.delete("x-forwarded-for");
		}
		return app.fetch(request);
	},
});

console.log(`人才搜索已启动：http://${server.hostname}:${server.port}`);

// 退出由应用自己的收尾流程统一负责（中止运行、停队列、关连接池后才退出），这里只把「停止监听」交给它。
// 另挂一个直接退出的信号处理会抢在收尾完成之前结束进程。
const SHUTDOWN = Symbol.for("talent-search.shutdown");
const BEFORE_SHUTDOWN = Symbol.for("talent-search.before-shutdown");
const hooks = globalThis as {
	[SHUTDOWN]?: true;
	[BEFORE_SHUTDOWN]?: () => unknown;
};
if (hooks[SHUTDOWN]) {
	hooks[BEFORE_SHUTDOWN] = () => server.stop();
} else {
	for (const signal of ["SIGINT", "SIGTERM"] as const)
		process.once(signal, () => {
			void server.stop(true).finally(() => process.exit(0));
		});
}
