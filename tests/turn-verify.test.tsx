import "./dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import type { Root } from "react-dom/client";
import type { Claim } from "#/kernel/search/query";
import type { Listing, RankedResult } from "#/kernel/search/result";
import {
	type ClaimVerification,
	NOTHING_TO_READ,
	VERIFY_FRONTIER,
	type Verdict,
	type VerifyProgress,
	type VerifyStreamEvent,
	type VerifyWindow,
} from "#/kernel/search/verification";
import { claim as claimed } from "./conditions";
import { evidence, experience } from "./rows";

const { act, use, useEffect } = await import("react");
const { createRoot, hydrateRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { MotionGlobalConfig } = await import("motion/react");
MotionGlobalConfig.skipAnimations = true;
const {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
	useNavigate,
} = await import("@tanstack/react-router");
const { ROOT_DATA } = await import("../scripts/design-system/preview/routed");
const { OUTCOME, RESULTS } = await import(
	"../scripts/design-system/preview/samples/people"
);
const { permissionsFor, ViewerPermissions } = await import(
	"#/components/viewer-permissions"
);
const { useWorkbench, SearchResultContext } = await import(
	"#/routes/s/$turnId/-lib/workbench"
);
const { useTurnVerify } = await import("#/routes/s/$turnId/-lib/turn-verify");
const { usePersonMatch } = await import("#/routes/s/$turnId/-lib/person-match");
const { usePicks } = await import("#/routes/s/$turnId/-lib/picks");
const { ResultList } = await import(
	"#/routes/s/$turnId/-components/result-list"
);
const { toFilters, validateView } = await import(
	"#/routes/s/$turnId/-lib/view-params"
);
const { timelineVerification } = await import(
	"#/routes/s/$turnId/-components/person"
);
const { Timeline } = await import("#/components/person-career");
const { Route: DetailRoute } = await import("#/routes/s/$turnId/p.$personId");

const must: Claim = {
	...claimed("研发", { criterion: "主导研发" }),
	id: "one",
};

/** 服务端替身：每个人的结论由用例改写，名单、不符与未读按同一套规则分。 */
type Judged = { verdict: Verdict; score?: number; reason?: string } | null;
const judged = new Map<string, Judged>();
let rankingOnly = false;
const boosts = new Set<string>();
const boost = claimed("团队", { mode: "boost", criterion: "带过研发团队" });
const nameOf = (id: string) => `合成人选${id}`;

function verdictOf(id: string): ClaimVerification {
	const known = rankingOnly && boosts.has(id) ? null : (judged.get(id) ?? null);
	const status = known?.verdict ?? "pending";
	return {
		conditionId: rankingOnly ? boost.id : must.id,
		mode: rankingOnly ? "boost" : "must",
		status,
		complete: known !== null,
		experienceId: known ? 1 : null,
		score: known?.score ?? null,
		quote: status === "fit" ? "主导研发工具链" : null,
		reason: known?.reason ?? null,
	};
}
function rowOf(id: string): RankedResult {
	const sample = RESULTS[0];
	assert.ok(sample);
	const verification = verdictOf(id);
	const verdict =
		verification.status === "pending" || verification.status === "absent"
			? null
			: verification.status;
	return {
		...sample,
		person: { ...sample.person, personId: id, name: nameOf(id) },
		verification: {
			personId: id,
			status: verification.status === "absent" ? "unfit" : verification.status,
			claims: [verification],
		},
		evidence: [
			evidence({
				verdict,
				matchScore: verification.score,
				quote: verification.quote,
				reason: verification.reason,
			}),
		],
		basis: [{ segments: 1, months: 12, endDate: null }],
	};
}
function outcomeFor(): Listing {
	const ids = [...judged.keys()];
	const settled = (id: string) => judged.get(id)?.verdict;
	const roster = ids
		.filter((id) => settled(id) === "fit" || settled(id) === "borderline")
		.sort((a, b) => (judged.get(b)?.score ?? 0) - (judged.get(a)?.score ?? 0));
	const excluded = ids.filter((id) => settled(id) === "unfit");
	const unread = ids.length - roster.length - excluded.length;
	const remaining = unread + boosts.size;
	const frontier = ids.slice(0, VERIFY_FRONTIER);
	const frontierUnread = frontier.filter(
		(id) => !settled(id) || boosts.has(id),
	).length;
	return {
		...OUTCOME,
		...NOTHING_TO_READ,
		order: "evidence",
		claims: rankingOnly ? [boost] : boosts.size ? [must, boost] : [must],
		verifiable: true,
		results: roster.slice(0, limit).map(rowOf),
		total: roster.length,
		excluded: excluded.length,
		unread,
		remaining,
		frontier: frontier.length,
		frontierUnread,
		empty:
			roster.length === 0 && remaining === 0 ? { kind: "noMatches" } : null,
	};
}

type RequestRecord = {
	turnId: string;
	mode: string;
	personIds?: string[];
	filters: Record<string, unknown>;
	after?: number;
	queueHash?: string;
	signal: AbortSignal;
	stream: ReadableStreamDefaultController<Uint8Array>;
};
const requests: RequestRecord[] = [];
const loads: string[] = [];
let detailLoads = 0;
let detailMounts = 0;
/** 名单里没有打开着的人时，单独取他一个人的结论。 */
const matchLoads: string[] = [];
let limit = Number.POSITIVE_INFINITY;
/** 单独取一个人的依据要不要失败。 */
let matchBroken = false;
let listBroken = false;
let current: ReturnType<typeof useTurnVerify>;
let available = true;

function mount(url: string, beforeDelivery?: () => Promise<void>) {
	let refreshList: (signal: AbortSignal) => Promise<void>;
	function read(turnId: string) {
		loads.push(turnId);
		if (listBroken) throw new Error("名单读取失败");
		return outcomeFor();
	}
	const rootRoute = createRootRoute({ component: Outlet });
	const turn = createRoute({
		getParentRoute: () => rootRoute,
		path: "/s/$turnId",
		validateSearch: validateView,
		loaderDeps: ({ search }) => search,
		loader: ({ params }) => read(params.turnId),
		component: Workbench,
	});
	const detail = createRoute({
		getParentRoute: () => turn,
		path: "p/$personId",
		shouldReload: DetailRoute.options.shouldReload as () => boolean,
		loader: ({ params }) => {
			detailLoads++;
			return params.personId;
		},
		component: Detail,
	});
	function Workbench() {
		const initial = turn.useLoaderData() as Listing;
		const { turnId } = turn.useParams();
		const view = turn.useSearch();
		const {
			data: outcome,
			stale,
			refresh,
		} = useWorkbench(initial, async () => {
			const data = read(turnId);
			await beforeDelivery?.();
			return data;
		});
		refreshList = refresh;
		const navigate = useNavigate();
		const picks = usePicks(turnId, outcome);
		const verification = useTurnVerify({
			turnId,
			listing: outcome,
			assessAvailable: available,
			filters: toFilters(view),
			stale,
			refresh,
		});
		current = verification;
		return (
			<>
				<ResultList
					outcome={outcome}
					verification={verification}
					onEditQuery={() => {}}
					canMore={false}
					growing={false}
					onMore={() => {}}
					turnId={turnId}
					picks={picks}
					spec={{
						conditions: outcome.claims,
					}}
					personId={undefined}
					wait={null}
					composer="sentence"
					onChange={(next) =>
						navigate({ to: ".", search: (old) => ({ ...old, ...next }) })
					}
					onReviseQuery={() => {}}
					failure={null}
				/>
				<SearchResultContext value={outcome}>
					<Outlet />
				</SearchResultContext>
			</>
		);
	}
	function Detail() {
		const personId = detail.useLoaderData() as string;
		const search = use(SearchResultContext);
		useEffect(() => {
			detailMounts++;
		}, []);
		const row = usePersonMatch({
			scope: JSON.stringify([
				turn.useParams().turnId,
				toFilters(turn.useSearch()),
			]),
			personId,
			search,
			load: async () => {
				matchLoads.push(personId);
				if (matchBroken) throw new Error("合成的网络故障");
				const { verification, evidence } = rowOf(personId);
				return { verification, evidence };
			},
		});
		return (
			<section aria-label="详情">
				<Timeline
					counted={new Set([1])}
					rows={[experience()]}
					verification={timelineVerification(
						row?.evidence ?? [],
						row?.verification,
						new Map([[must.id, must.label]]),
					)}
				/>
			</section>
		);
	}
	const router = createRouter({
		history: createMemoryHistory({ initialEntries: [url] }),
		routeTree: rootRoute.addChildren([turn.addChildren([detail])]),
	});
	return {
		router,
		refresh: () => refreshList(new AbortController().signal),
		render: () =>
			act(async () => {
				root.render(
					<ViewerPermissions value={permissionsFor(ROOT_DATA.user)}>
						<RouterProvider router={router} />
					</ViewerPermissions>,
				);
				await router.load();
			}),
	};
}

const original = {
	fetch: globalThis.fetch,
	setTimeout: globalThis.setTimeout,
	clearTimeout: globalThis.clearTimeout,
};
/** 隔几秒重取名单的定时器由用例推进，其余照常。 */
const delayed: (() => void)[] = [];
let host: HTMLElement;
let root: Root;
let status = 200;
beforeEach(() => {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	judged.clear();
	rankingOnly = false;
	boosts.clear();
	requests.length = 0;
	loads.length = 0;
	delayed.length = 0;
	matchLoads.length = 0;
	detailLoads = 0;
	detailMounts = 0;
	limit = Number.POSITIVE_INFINITY;
	matchBroken = false;
	listBroken = false;
	available = true;
	sessionStorage.clear();
	status = 200;
	Object.assign(globalThis, {
		setTimeout: (work: () => void, ms?: number, ...rest: unknown[]) => {
			if (ms !== 3_000)
				return original.setTimeout(work as TimerHandler, ms, ...rest);
			delayed.push(work);
			return work;
		},
		clearTimeout: (
			handle: Parameters<typeof clearTimeout>[0] | (() => void),
		) => {
			if (typeof handle !== "function") return original.clearTimeout(handle);
			const i = delayed.indexOf(handle);
			if (i >= 0) delayed.splice(i, 1);
		},
		fetch: async (url: string, options: RequestInit) => {
			assert.equal(url, "/api/search/verify");
			assert.equal(options.method, "POST");
			const body = new ReadableStream<Uint8Array>({
				start(stream) {
					requests.push({
						...JSON.parse(String(options.body)),
						signal: options.signal,
						stream,
					});
					options.signal?.addEventListener("abort", () => stream.close(), {
						once: true,
					});
				},
			});
			return { status, body };
		},
	});
});
afterEach(async () => {
	await act(async () => root.unmount());
	Object.assign(globalThis, original);
	document.body.innerHTML = "";
});

function request(i: number) {
	const r = requests[i];
	assert.ok(r, `缺少第 ${i + 1} 次请求`);
	return r;
}
const send = (i: number, ...events: VerifyStreamEvent[]) =>
	act(async () => {
		const bytes = new TextEncoder().encode(
			events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""),
		);
		// 一条事件可能被拆在几块里到达
		const { stream } = request(i);
		stream.enqueue(bytes.slice(0, 5));
		stream.enqueue(bytes.slice(5));
		await new Promise((resolve) => original.setTimeout(resolve, 5));
	});
const progress = (
	over: Partial<VerifyProgress>,
	window?: VerifyWindow,
): VerifyStreamEvent => ({
	type: "progress",
	window,
	done: 0,
	total: 0,
	confirmed: 0,
	excluded: 0,
	failed: 0,
	...over,
});
const finish = (i: number, failed = 0, verified = 1) =>
	act(async () => {
		request(i).stream.enqueue(
			new TextEncoder().encode(
				`data: ${JSON.stringify({ type: "done", verified, cached: 0, failed })}\n\n`,
			),
		);
		request(i).stream.close();
		await new Promise((resolve) => original.setTimeout(resolve, 5));
	});
const cut = (i: number) =>
	act(async () => {
		request(i).stream.close();
		await new Promise((resolve) => original.setTimeout(resolve, 5));
	});
const tick = () =>
	act(async () => {
		delayed.shift()?.();
		await new Promise((resolve) => original.setTimeout(resolve, 5));
	});
const text = () => host.textContent ?? "";
const rows = () =>
	[...host.querySelectorAll<HTMLElement>("[data-person-id]")].map(
		(row) => row.dataset.personId,
	);
const buttons = () =>
	[...document.querySelectorAll("button")].map((b) => b.textContent ?? "");
const press = async (label: string) => {
	const button = [...document.querySelectorAll("button")].find(
		(b) => b.textContent === label,
	);
	assert.ok(button, `没有「${label}」按钮，现有：${buttons().join("、")}`);
	await act(async () => {
		button.click();
		await new Promise((resolve) => original.setTimeout(resolve, 5));
	});
};
const unread = (...ids: string[]) => {
	for (const id of ids) judged.set(id, null);
};
const fit = (id: string, score = 90) =>
	judged.set(id, { verdict: "fit", score, reason: "负责从设计到交付" });
const unfit = (id: string) =>
	judged.set(id, { verdict: "unfit", reason: "只是挂名" });

describe("自动核验", () => {
	test("首屏计时跟随实际名单渲染，同一轮不会把进度通知算作新行", async () => {
		const measured = (name: string) =>
			performance.getEntriesByName(`verify.${name}`, "measure").length;
		performance.clearMeasures();
		unread("a", "b", "c", "d", "e");
		await mount("/s/timing").render();
		await send(0, progress({ total: 5 }));
		assert.equal(measured("progress"), 1);
		assert.equal(measured("firstRow"), 0);
		fit("a");
		await send(0, progress({ total: 5, rosterChanged: true }));
		assert.equal(measured("confirmed"), 1);
		assert.equal(measured("firstRow"), 1);
		for (const id of ["b", "c", "d", "e"]) fit(id);
		await send(
			0,
			progress({ total: 5, done: 5, confirmed: 5, rosterChanged: true }),
		);
		assert.equal(measured("fiveRows"), 0);
		await finish(0);
		assert.equal(measured("firstRow"), 1);
		assert.equal(measured("fiveRows"), 1);
		assert.equal(measured("end"), 1);
	});

	test("打开名单就核验最前的一批；不能核验、已读完或离开页面时不发请求", async () => {
		unread("a", "b");
		const page = mount("/s/t1");
		await page.render();
		assert.equal(requests.length, 1);
		assert.partialDeepStrictEqual(request(0), {
			turnId: "t1",
			mode: "frontier",
			filters: {},
		});
		assert.equal(request(0).personIds, undefined);
		await act(async () => root.unmount());
		assert.ok(request(0).signal.aborted);

		root = createRoot(host);
		available = false;
		await mount("/s/t1").render();
		assert.equal(requests.length, 1);
		await act(async () => root.unmount());

		root = createRoot(host);
		available = true;
		fit("a");
		unfit("b");
		await mount("/s/t1").render();
		assert.equal(requests.length, 1, "都有结论就不再核验");
		assert.equal(current.busy, false);
	});

	test("还没有人确认时写进度；确认的人陆续出现，隔几秒取一次名单，读完立即再取一次", async () => {
		unread("a", "b", "c");
		await mount("/s/t1").render();
		assert.match(text(), /正在核验经历…/);
		assert.doesNotMatch(text(), /没有找到|不符合/);
		await send(0, progress({ total: 3 }));
		assert.match(text(), /正在核验经历 0\/3…/);
		assert.equal(loads.length, 1, "没有新结论就不重取");

		fit("a", 80);
		await send(0, progress({ done: 1, total: 3, confirmed: 1 }));
		assert.equal(loads.length, 2);
		assert.deepEqual(rows(), ["a"]);
		assert.match(text(), /1 人 · 按匹配度排序.*正在核验经历 1\/3…/);

		fit("b", 95);
		await send(0, progress({ done: 2, total: 3, confirmed: 2 }));
		assert.equal(loads.length, 2, "几秒内不重复取");
		assert.deepEqual(rows(), ["a"]);
		await tick();
		assert.equal(loads.length, 3);
		assert.deepEqual(rows(), ["b", "a"], "分高的排到前面");

		unfit("c");
		await send(0, progress({ done: 3, total: 3, confirmed: 2, excluded: 1 }));
		await finish(0);
		assert.equal(loads.length, 4, "读完不等下一次定时");
		assert.equal(current.busy, false);
		assert.doesNotMatch(text(), /正在核验|重试/);
		assert.doesNotMatch(text(), /人不符|继续搜索/);
		assert.equal(requests.length, 1);
	});

	test("先有不符，第一人确认不等加分项和冷却，后续新增合并重取", async () => {
		unread("a", "b", "c", "d");
		await mount("/s/early").render();
		await send(0, progress({ total: 4 }));
		unfit("a");
		const counts = { done: 1, total: 4, excluded: 1 };
		await send(0, progress(counts));
		assert.equal(loads.length, 2);
		fit("b", 80);
		await send(0, progress({ ...counts, rosterChanged: true }));
		assert.deepEqual(rows(), ["b"]);
		assert.equal(loads.length, 3);
		assert.match(text(), /正在核验经历 1\/4/);

		fit("c", 95);
		await send(0, progress({ ...counts, rosterChanged: true }));
		fit("d", 90);
		await send(
			0,
			progress({ ...counts, done: 2, confirmed: 1, rosterChanged: true }),
		);
		assert.equal(loads.length, 3);
		assert.equal(delayed.length, 1);
		await tick();
		assert.deepEqual(rows(), ["c", "d", "b"]);
		assert.equal(loads.length, 4);
	});

	test("第一次确认时上一趟还没取完，等取完立即补取，收尾仍然串行", async () => {
		unread("a", "b", "c");
		const first = Promise.withResolvers<void>();
		const second = Promise.withResolvers<void>();
		await mount("/s/in-flight", () =>
			loads.length === 2 ? first.promise : second.promise,
		).render();
		await send(0, progress({ total: 3 }));
		const counts = { done: 1, total: 3, failed: 1 };
		await send(0, progress(counts));
		fit("b", 80);
		await send(0, progress({ ...counts, rosterChanged: true }));
		assert.equal(loads.length, 2, "首位确认不打断在途刷新");
		await act(async () => first.resolve());
		assert.deepEqual(rows(), [], "第一趟读取时还没有人确认");
		assert.equal(loads.length, 3, "不用等冷却");
		fit("c", 95);
		await send(
			0,
			progress({ ...counts, done: 2, confirmed: 1, rosterChanged: true }),
		);
		await finish(0, 1);
		assert.equal(loads.length, 3, "收尾也不打断在途刷新");
		assert.equal(current.busy, true);
		await act(async () => second.resolve());
		assert.deepEqual(rows(), ["c", "b"]);
		assert.equal(current.busy, false);
		assert.equal(loads.length, 4, "待取与收尾合并");
		await tick();
		assert.equal(loads.length, 4);
	});

	test("切换筛选后，在途的旧名单刷新结束时不再补取", async () => {
		unread("a", "b", "c");
		const held = Promise.withResolvers<void>();
		const page = mount("/s/change", () => held.promise);
		await page.render();
		await send(0, progress({ total: 3 }));
		unfit("a");
		await send(0, progress({ done: 1, total: 3, excluded: 1 }));
		fit("b");
		await send(
			0,
			progress({ done: 1, total: 3, excluded: 1, rosterChanged: true }),
		);
		await act(async () => {
			await page.router.navigate({
				to: ".",
				search: { kind: "external" },
			} as never);
		});
		assert.ok(request(0).signal.aborted);
		assert.equal(requests.length, 2);
		const prior = loads.length;
		await act(async () => held.resolve());
		await tick();
		assert.equal(loads.length, prior);
	});

	test("中途重读失败不打断核验，结束时以最后一次读取为准", async () => {
		unread("a", "b");
		await mount("/s/preview").render();
		listBroken = true;
		fit("a");
		await send(0, progress({ total: 2, rosterChanged: true }));
		assert.equal(loads.length, 2);
		assert.ok(current.busy);
		assert.ok(!has("刷新名单"));
		listBroken = false;
		fit("b");
		await finish(0);
		assert.deepEqual(rows(), ["a", "b"]);
		assert.ok(!has("刷新名单"));
		assert.equal(requests.length, 1);
	});

	test("收尾读取失败保留已有名单，只重读名单，不重跑核验或移动游标", async () => {
		fit("a");
		unread("b", "c");
		await mount("/s/delivery").render();
		await send(0, progress({ total: 2 }, { queueHash: "same", cursor: 3 }));
		fit("b");
		listBroken = true;
		await finish(0);
		assert.deepEqual(rows(), ["a"]);
		assert.match(text(), /名单未能更新/);
		assert.doesNotMatch(text(), /继续搜索|尚未确认|正在核验/);
		await press("刷新名单");
		assert.ok(has("刷新名单"));
		listBroken = false;
		await press("刷新名单");
		assert.deepEqual(rows(), ["a", "b"]);
		assert.match(text(), /还有 1 人尚未确认/);
		assert.equal(requests.length, 1);
		await press("继续搜索");
		assert.equal(request(1).after, 3);
	});

	test("断流后空名单重读失败时，不推断没有结果", async () => {
		unread("a");
		await mount("/s/no-rows").render();
		listBroken = true;
		fit("a");
		await cut(0);
		assert.match(text(), /名单未能更新/);
		assert.doesNotMatch(text(), /没有找到|继续搜索|尚未确认/);
		listBroken = false;
		await press("刷新名单");
		assert.deepEqual(rows(), ["a"]);
		assert.equal(requests.length, 1);
	});

	test("上一次快照为空，收尾失败仍有刷新入口", async () => {
		unread("a");
		await mount("/s/empty-preview").render();
		await send(0, progress({ total: 1 }));
		unfit("a");
		await send(0, progress({ total: 1, done: 1, excluded: 1 }));
		listBroken = true;
		await finish(0);
		assert.ok(has("刷新名单"));
		assert.doesNotMatch(text(), /没有找到/);
		listBroken = false;
		await press("刷新名单");
		assert.match(text(), /没有找到符合要求的人选/);
		assert.equal(requests.length, 1);
	});

	test("展开下一页时收尾读取还在路上，不能把新名单截短", async () => {
		limit = 1;
		fit("a");
		unread("b", "c");
		const held = Promise.withResolvers<void>();
		const page = mount("/s/more-page", () => held.promise);
		await page.render();
		fit("b");
		await finish(0);
		assert.equal(current.busy, true);
		limit = 2;
		await act(async () => {
			await page.router.navigate({ to: ".", search: { n: 100 } } as never);
		});
		assert.deepEqual(rows(), ["a", "b"]);
		fit("c", 99);
		await act(async () => held.resolve());
		assert.deepEqual(rows(), ["c", "a"]);
		assert.equal(current.busy, false);
		assert.equal(requests.length, 1);
	});

	test("打开详情沿用核验期间的最新名单，导航重取成功后不再提示刷新", async () => {
		unread("a", "b");
		const page = mount("/s/return");
		await page.render();
		fit("a");
		await send(0, progress({ total: 2, rosterChanged: true }));
		await act(async () => {
			await page.router.navigate({ to: "/s/return/p/a" } as never);
		});
		assert.deepEqual(rows(), ["a"]);
		assert.equal(matchLoads.length, 0);
		listBroken = true;
		await finish(0);
		assert.ok(has("刷新名单"));
		assert.equal(detailMounts, 1);
		listBroken = false;
		fit("b");
		await act(async () => {
			await page.router.invalidate({ sync: true });
		});
		assert.deepEqual(rows(), ["a", "b"]);
		assert.ok(!has("刷新名单"));
		assert.equal(requests.length, 1);
	});

	test("名单更新时开着的详情不重取、不重建，内容跟着变", async () => {
		unread("a", "b");
		const page = mount("/s/t1/p/a");
		await page.render();
		assert.equal(detailLoads, 1);
		await send(0, progress({ total: 2 }));
		fit("a");
		await send(0, progress({ done: 1, total: 2, confirmed: 1 }));
		assert.match(
			host.querySelector("#exp-1")?.textContent ?? "",
			/主导研发工具链.*负责从设计到交付/,
		);
		fit("b");
		await send(0, progress({ done: 2, total: 2, confirmed: 2 }));
		await finish(0);
		assert.ok(loads.length >= 3);
		assert.equal(detailLoads, 1, "不重复记一次查看");
		assert.equal(detailMounts, 1);
		await act(async () => {
			await page.router.invalidate();
		});
		assert.equal(detailLoads, 2, "改了这个人的资料时照样重取");
	});

	test("换搜索、换筛选立即中止旧请求，新请求带上当前的筛选", async () => {
		unread("a", "b");
		const page = mount("/s/t1");
		await page.render();
		await act(async () => {
			await page.router.navigate({
				to: ".",
				search: { kind: "external" },
			} as never);
		});
		assert.ok(request(0).signal.aborted);
		assert.deepEqual(request(1).filters, { kind: "external" });
		await act(async () => {
			await page.router.navigate({ to: "/s/t2" } as never);
		});
		assert.ok(request(1).signal.aborted);
		assert.partialDeepStrictEqual(request(2), { turnId: "t2", filters: {} });
		assert.equal(requests.length, 3);
	});
});

const has = (label: string) => buttons().includes(label);

describe("继续搜索", () => {
	test("服务未启动时如实提示，中途断流后只数仍未确认的人", async () => {
		unread("a", "b");
		status = 503;
		await mount("/s/unavailable").render();
		assert.match(text(), /暂时无法继续搜索/);
		status = 200;
		await press("继续搜索");
		assert.equal(request(1).mode, "more");
		await send(1, progress({ total: 2 }));
		fit("a");
		await cut(1);
		assert.deepEqual(rows(), ["a"]);
		assert.match(text(), /还有 1 人尚未确认是否符合要求/);
		assert.doesNotMatch(text(), /暂时无法|网络|服务器|重试/);
		await press("继续搜索");
		fit("b");
		await finish(2);
		assert.deepEqual(rows(), ["a", "b"]);
		assert.ok(!has("继续搜索"));
		assert.equal(requests.length, 3);
	});

	test("有未确认和待加分的不同人选时，只报告去留未定的人数", async () => {
		fit("a");
		boosts.add("a");
		unread("b");
		unfit("c");
		await mount("/s/mixed-unread").render();
		await finish(0, 2);
		assert.deepEqual(rows(), ["a"]);
		assert.match(text(), /还有 1 人尚未确认是否符合要求/);
		assert.doesNotMatch(text(), /人不符|重试|网络|服务器|加分项尚未评完/);
		assert.ok(has("继续搜索"));
	});

	test("只剩首批加分项时不报告入选失败", async () => {
		fit("a");
		boosts.add("a");
		await mount("/s/mixed").render();
		await finish(0, 1, 0);
		assert.deepEqual(rows(), ["a"]);
		assert.doesNotMatch(text(), /暂时无法|尚未确认|核验完|重试|继续搜索/);
	});

	test("只有加分项需要核验时，保留完善排序入口", async () => {
		rankingOnly = true;
		fit("a");
		boosts.add("a");
		await mount("/s/boost").render();
		await finish(0, 1);
		assert.match(text(), /1 人的加分项尚未评完/);
		assert.match(text(), /待核验/);
		assert.doesNotMatch(text(), /尚未确认|重试/);
		await press("继续搜索");
		boosts.clear();
		await finish(1);
		assert.ok(!has("继续搜索"));
	});

	test("已确认人选后面的加分项也可以继续查", async () => {
		for (let i = 0; i <= VERIFY_FRONTIER; i++) fit(String(i));
		boosts.add(String(VERIFY_FRONTIER));
		limit = 2;
		await mount("/s/boost-more").render();
		assert.equal(requests.length, 0);
		await press("继续搜索");
		assert.equal(request(0).mode, "more");
	});

	test("名单只有确认人选，切换地址参数也不提供另一份名单", async () => {
		fit("a");
		unfit("b");
		await mount("/s/only?excluded=true").render();
		assert.deepEqual(rows(), ["a"]);
		assert.doesNotMatch(text(), /人不符|返回名单|重新核验/);
	});

	test("前 150 人都没读成时能推进到后面，回绕后保存新的位置", async () => {
		const ids = Array.from({ length: VERIFY_FRONTIER + 1 }, (_, i) =>
			String(i),
		);
		unread(...ids);
		await mount("/s/forward").render();
		const window = (cursor: number) => ({ cursor, queueHash: "same" });
		await send(0, progress({ total: 150 }, window(150)));
		await finish(0, 150, 0);
		assert.match(text(), /暂时无法继续搜索/);
		assert.doesNotMatch(text(), /没有找到|网络|服务器|重试/);
		await press("继续搜索");
		assert.partialDeepStrictEqual(request(1), {
			mode: "more",
			after: 150,
			queueHash: "same",
		});
		await send(1, progress({ total: 1 }, window(151)));
		fit("150");
		await finish(1);
		assert.deepEqual(rows(), ["150"]);
		await press("继续搜索");
		assert.equal(request(2).after, 151);
		await send(2, progress({ total: 150 }, window(150)));
		await cut(2);
		await press("继续搜索");
		assert.equal(request(3).after, 150);
	});

	test("排除全部已查的人不能提前宣布没有结果", async () => {
		for (let i = 0; i < VERIFY_FRONTIER; i++) unfit(String(i));
		unread("last");
		await mount("/s/unread").render();
		assert.doesNotMatch(text(), /没有找到|查看.*不符/);
		await press("继续搜索");
		unfit("last");
		await finish(0);
		assert.match(text(), /没有找到符合要求的人选/);
		assert.ok(!has("继续搜索"));
	});

	test("整页刷新后首次补读不覆盖标签页已保存的续搜位置", async () => {
		await act(async () => root.unmount());
		unread("a");
		const turnId = "hydrated";
		const filters = {};
		sessionStorage.setItem(
			`talent-search:verify:${JSON.stringify([turnId, filters])}`,
			JSON.stringify({ cursor: 300, queueHash: "same" }),
		);
		function Probe() {
			current = useTurnVerify({
				turnId,
				listing: outcomeFor(),
				assessAvailable: true,
				filters,
				stale: false,
				refresh: async () => {},
			});
			return <span>名单</span>;
		}
		host.innerHTML = renderToString(<Probe />);
		await act(async () => {
			root = hydrateRoot(host, <Probe />);
		});
		await send(0, progress({ total: 150 }, { queueHash: "same", cursor: 150 }));
		await finish(0, 1);
		await act(async () => current.verifyMore());
		assert.equal(request(1).after, 300);
	});

	test("队列顺序变化时，自动补读为新队列初始化位置", async () => {
		unread("a");
		await mount("/s/reordered").render();
		await send(0, progress({ total: 150 }, { queueHash: "old", cursor: 150 }));
		await finish(0);
		await press("继续搜索");
		await send(1, progress({ total: 150 }, { queueHash: "old", cursor: 300 }));
		await act(async () => root.unmount());
		root = createRoot(host);
		await mount("/s/reordered").render();
		await send(2, progress({ total: 150 }, { queueHash: "new", cursor: 150 }));
		await finish(2);
		await press("继续搜索");
		assert.equal(request(3).queueHash, "new");
		assert.equal(request(3).after, 150);
	});

	test("离开时停止请求。回来自动补读首批不回退位置，换筛选时丢弃旧位置", async () => {
		unread("a");
		await mount("/s/position").render();
		await send(0, progress({ total: 150 }, { queueHash: "same", cursor: 150 }));
		await finish(0, 1);
		await press("继续搜索");
		await send(1, progress({ total: 150 }, { queueHash: "same", cursor: 300 }));
		await act(async () => root.unmount());
		assert.ok(request(1).signal.aborted);
		root = createRoot(host);
		const next = mount("/s/position");
		await next.render();
		await send(2, progress({ total: 150 }, { queueHash: "same", cursor: 150 }));
		await finish(2, 1);
		await press("继续搜索");
		assert.equal(request(3).after, 300);
		await act(async () => {
			await next.router.navigate({
				to: ".",
				search: { kind: "external" },
			} as never);
		});
		await finish(4, 1);
		await press("继续搜索");
		assert.equal(request(5).after, undefined);
		assert.equal(request(5).queueHash, undefined);
	});

	test("现在不能核验：一个人都没确认时说清原因并给去处；已有确认的人时照常列出，写明还有几人没核验", async () => {
		available = false;
		unread("a", "b");
		await mount("/s/t1").render();
		assert.match(text(), /现在不能核验经历/);
		assert.match(text(), /AI 服务还没有开通/);
		const way = [...host.querySelectorAll("a")].find((a) =>
			a.getAttribute("href")?.startsWith("/?mode=keyword"),
		);
		assert.ok(way, "给一条能走的路");
		assert.doesNotMatch(text(), /正在核验|重试/);
		await act(async () => root.unmount());

		root = createRoot(host);
		fit("a");
		await mount("/s/t1").render();
		assert.deepEqual(rows(), ["a"]);
		assert.match(text(), /还有 1 人尚未确认是否符合要求/);
		assert.ok(!has("继续搜索"));
	});
});

describe("打开着的人始终跟得上", () => {
	test("排到没加载的后面：详情照样有最新结论，不重取档案、不动名单", async () => {
		fit("a", 90);
		fit("b", 80);
		const page = mount("/s/focus/p/a");
		await page.render();
		assert.deepEqual(rows(), ["a", "b"]);
		assert.equal(matchLoads.length, 0, "名单里有他就用那一行");

		// 名单只加载一人，刷新后他被挤到后面。
		limit = 1;
		judged.set("b", { verdict: "fit", score: 95, reason: "负责交付" });
		judged.set("a", { verdict: "fit", score: 85, reason: "重新读过" });
		await act(async () => {
			await page.refresh();
		});
		assert.deepEqual(rows(), ["b"]);
		assert.deepEqual(matchLoads, ["a"]);
		const shown = () => host.querySelector("#exp-1")?.textContent ?? "";
		assert.match(shown(), /重新读过/);

		assert.equal(page.router.state.location.pathname, "/s/focus/p/a");
		assert.equal(page.router.state.location.searchStr, "");
		assert.equal(detailLoads, 1, "不重复记一次查看");
		assert.equal(detailMounts, 1);
	});

	test("换了筛选又没取到新的依据：不拿按另一组经历下的旧结论顶上；同一组筛选里取失败才先留着旧的", async () => {
		fit("a", 90);
		fit("b", 95);
		limit = 1;
		const page = mount("/s/scope/p/a");
		await page.render();
		const shown = () => host.querySelector("#exp-1")?.textContent ?? "";
		assert.deepEqual(rows(), ["b"]);
		assert.match(shown(), /负责从设计到交付/);

		matchBroken = true;
		await act(async () => {
			await page.refresh();
		});
		assert.equal(matchLoads.length, 2);
		assert.match(shown(), /负责从设计到交付/, "只是刷新没取到，先留着");

		await act(async () => {
			await page.router.navigate({
				to: ".",
				search: { kind: "external" },
			} as never);
		});
		assert.equal(matchLoads.length, 3);
		assert.doesNotMatch(shown(), /负责从设计到交付|主导研发工具链/);

		matchBroken = false;
		await act(async () => {
			await page.refresh();
		});
		assert.match(shown(), /负责从设计到交付/);
	});

	test("换看另一个人只取他的档案，不重取整个名单", async () => {
		fit("a");
		fit("b");
		const page = mount("/s/switch/p/a");
		await page.render();
		assert.equal(loads.length, 1);
		await act(async () => {
			await page.router.navigate({
				to: "/s/$turnId/p/$personId",
				params: { turnId: "switch", personId: "b" },
			} as never);
		});
		assert.equal(page.router.state.location.pathname, "/s/switch/p/b");
		assert.equal(loads.length, 1);
		assert.equal(detailLoads, 2);
	});
});
