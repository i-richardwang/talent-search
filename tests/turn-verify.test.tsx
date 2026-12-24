import "./dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import type { Root } from "react-dom/client";
import type { Claim } from "#/kernel/search/query";
import type { Listing, RankedResult } from "#/kernel/search/result";
import {
	type ClaimVerification,
	canRecheck,
	NOTHING_TO_READ,
	standingOf,
	VERIFY_FRONTIER,
	type Verdict,
	type VerifyProgress,
	type VerifyStreamEvent,
	type VerifyWindow,
} from "#/kernel/search/verification";
import type { View } from "#/routes/s/$turnId/-lib/view-params";
import { claim as claimed } from "./conditions";
import { evidence, experience } from "./rows";

const { act, use, useEffect } = await import("react");
const { createRoot } = await import("react-dom/client");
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
	useRouter,
} = await import("@tanstack/react-router");
const { ROOT_DATA } = await import("../scripts/design-system/preview/routed");
const { OUTCOME, RESULTS } = await import(
	"../scripts/design-system/preview/samples/people"
);
const { permissionsFor, ViewerPermissions } = await import(
	"#/components/viewer-permissions"
);
const { Toaster } = await import("#/components/ui/toast");
const { refreshRoute } = await import("#/routes/-lib/refresh");
const { useTurnVerify, VerificationContext } = await import(
	"#/routes/s/$turnId/-lib/turn-verify"
);
const { usePersonMatch } = await import("#/routes/s/$turnId/-lib/person-match");
const { usePicks } = await import("#/routes/s/$turnId/-lib/picks");
const { ResultList } = await import(
	"#/routes/s/$turnId/-components/result-list"
);
const { rosterView, toFilters, validateView } = await import(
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
const nameOf = (id: string) => `合成人选${id}`;

function verdictOf(id: string): ClaimVerification {
	const known = judged.get(id) ?? null;
	const status = known?.verdict ?? "pending";
	return {
		conditionId: must.id,
		mode: "must",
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
	const { verdict = null } = judged.get(id) ?? {};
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
function outcomeFor(view: View): Listing {
	const ids = [...judged.keys()];
	const settled = (id: string) => judged.get(id)?.verdict;
	const roster = ids
		.filter((id) => settled(id) === "fit" || settled(id) === "borderline")
		.sort((a, b) => (judged.get(b)?.score ?? 0) - (judged.get(a)?.score ?? 0));
	const excluded = ids.filter((id) => settled(id) === "unfit");
	const unread = ids.length - roster.length - excluded.length;
	const remaining = unread;
	const frontier = ids.slice(0, VERIFY_FRONTIER);
	const frontierUnread = frontier.filter((id) => !settled(id)).length;
	return {
		...OUTCOME,
		...NOTHING_TO_READ,
		order: "evidence",
		claims: [must],
		verifiable: true,
		results: (view.excluded ? excluded : roster).slice(0, limit).map(rowOf),
		total: roster.length,
		excluded: excluded.length,
		unread,
		remaining,
		frontier: frontier.length,
		frontierUnread,
		empty:
			roster.length === 0 && frontierUnread === 0
				? { kind: "allExcluded", excluded: excluded.length, remaining }
				: null,
	};
}

type RequestRecord = {
	turnId: string;
	mode: string;
	personIds?: string[];
	filters: Record<string, unknown>;
	force?: boolean;
	after?: number;
	positions?: number[];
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
let current: ReturnType<typeof useTurnVerify>;
let picks: ReturnType<typeof usePicks>;
let available = true;

function mount(url: string, afterRefresh?: () => Promise<void>) {
	const rootRoute = createRootRoute({ component: Outlet });
	const turn = createRoute({
		getParentRoute: () => rootRoute,
		path: "/s/$turnId",
		validateSearch: validateView,
		loaderDeps: ({ search }) => search,
		loader: ({ params, deps }) => {
			loads.push(`${params.turnId}:${rosterView(deps)}`);
			return outcomeFor(deps);
		},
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
		const outcome = turn.useLoaderData() as Listing;
		const { turnId } = turn.useParams();
		const view = turn.useSearch();
		const router = useRouter();
		const navigate = useNavigate();
		picks = usePicks(turnId, outcome, rosterView(view));
		const verification = useTurnVerify({
			turnId,
			listing: outcome,
			assessAvailable: available,
			filters: toFilters(view),
			viewing: rosterView(view),
			refresh: async () => {
				await refreshRoute(router, "/s/$turnId");
				await afterRefresh?.();
			},
			onMoved: picks.remove,
			standing: async (id) =>
				judged.has(id) ? standingOf(rowOf(id).verification.claims) : null,
		});
		current = verification;
		return (
			<>
				<ResultList
					outcome={outcome}
					verification={verification}
					excluded={view.excluded}
					onEditQuery={() => {}}
					canMore={false}
					growing={false}
					onMore={() => {}}
					turnId={turnId}
					picks={picks}
					spec={{ conditions: [must] }}
					personId={undefined}
					wait={null}
					composer="sentence"
					onChange={(next) =>
						navigate({ to: ".", search: (old) => ({ ...old, ...next }) })
					}
					onReviseQuery={() => {}}
					failure={null}
				/>
				<VerificationContext value={verification}>
					<Outlet />
				</VerificationContext>
			</>
		);
	}
	function Detail() {
		const personId = detail.useLoaderData() as string;
		const search = turn.useLoaderData() as Listing;
		const verification = use(VerificationContext);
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
				{row && canRecheck(row.verification) && (
					<button
						type="button"
						onClick={() => verification?.reverifyPerson(personId)}
					>
						详情里重新核验
					</button>
				)}
			</section>
		);
	}
	const router = createRouter({
		history: createMemoryHistory({ initialEntries: [url] }),
		routeTree: rootRoute.addChildren([turn.addChildren([detail])]),
	});
	return {
		router,
		render: () =>
			act(async () => {
				root.render(
					<ViewerPermissions value={permissionsFor(ROOT_DATA.user)}>
						<RouterProvider router={router} />
						<Toaster />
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
	requests.length = 0;
	loads.length = 0;
	delayed.length = 0;
	matchLoads.length = 0;
	detailLoads = 0;
	detailMounts = 0;
	limit = Number.POSITIVE_INFINITY;
	matchBroken = false;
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
const finish = (i: number, failed = 0) =>
	act(async () => {
		request(i).stream.enqueue(
			new TextEncoder().encode(
				`data: ${JSON.stringify({ type: "done", verified: 1, cached: 0, failed })}\n\n`,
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
		assert.equal(current.failed, false);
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
		assert.match(text(), /1 人不符/);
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
		assert.deepEqual(rows(), ["b"]);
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

	test("只是切到不符的人再切回来：核验照常进行，不重新发起", async () => {
		unread("a", "b", "c");
		unfit("c");
		fit("a");
		await mount("/s/t1").render();
		await press("查看 1 人不符");
		await press("返回名单");
		assert.equal(requests.length, 1);
		assert.equal(request(0).signal.aborted, false);
	});
});

describe("没核验完", () => {
	test("服务没开始或中途断开：给重试，已确认的人留着；重试接着同一批看", async () => {
		unread("a", "b");
		status = 503;
		await mount("/s/t1").render();
		assert.match(text(), /还有人没核验完/);
		status = 200;
		await press("重试未完成");
		assert.equal(request(1).mode, "frontier");
		await send(1, progress({ total: 2 }));
		fit("a");
		await send(1, progress({ done: 1, total: 2, confirmed: 1 }));
		await cut(1);
		assert.deepEqual(rows(), ["a"]);
		assert.match(text(), /还有人没核验完。重试未完成/);
		await press("重试未完成");
		assert.equal(request(2).mode, "frontier");
		fit("b");
		await finish(2);
		assert.deepEqual(rows(), ["a", "b"]);
		assert.doesNotMatch(text(), /还有人没核验完/);
		assert.equal(requests.length, 3, "不自动反复重试");
	});

	test("走到结尾但有人没读成：同样给重试", async () => {
		fit("a");
		unread("b");
		await mount("/s/t1").render();
		await finish(0, 1);
		assert.equal(current.failed, true);
		assert.match(text(), /还有人没核验完。重试未完成/);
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
		assert.match(text(), /还有 1 人没有核验/);
		assert.ok(!buttons().includes("接着看"));
	});
});

describe("范围之外的人", () => {
	const crowd = Array.from({ length: VERIFY_FRONTIER + 20 }, (_, i) =>
		String(i).padStart(3, "0"),
	);

	test("最前的一批读完后一行说明加「接着看」，点了才往后读", async () => {
		unread(...crowd);
		for (const id of crowd.slice(0, VERIFY_FRONTIER)) unfit(id);
		fit("000");
		await mount("/s/t1").render();
		assert.equal(requests.length, 0, "不自行往后读");
		assert.match(
			text(),
			/候选人较多，已优先核验最可能符合的 150 人。补充条件可覆盖更多人。接着看/,
		);
		await press("接着看");
		assert.equal(request(0).mode, "more");
		await send(0, progress({ total: 20 }));
		assert.match(text(), /正在核验经历 0\/20…/);
		assert.ok(!buttons().includes("接着看"));
		await cut(0);
		await press("重试未完成");
		assert.equal(request(1).mode, "more", "重试的还是这一批");
	});

	test("读过的都不符：直接给接着看和查看不符的人；往后看时改报进度，断流后给出重试", async () => {
		unread(...crowd);
		for (const id of crowd.slice(0, VERIFY_FRONTIER)) unfit(id);
		await mount("/s/t1").render();
		assert.match(text(), /核验过的 150 人都不符合/);
		assert.match(text(), /还有 20 人没看/);
		await press("接着看");
		assert.equal(request(0).mode, "more");
		assert.match(text(), /正在核验经历…/);
		assert.doesNotMatch(text(), /都不符合/);
		await cut(0);
		assert.match(text(), /还有人没核验完/);
		await press("重试未完成");
		assert.equal(request(1).mode, "more", "重试仍接着看下一批");
		await finish(1);
		await press("查看 150 人不符");
		assert.equal(rows().length, VERIFY_FRONTIER);
	});
});

describe("不符的人", () => {
	test("名单上没有他们，也没有「全部 / 仅看符合 / 隐藏不符」；一个链接在两份列表间切换，理由写在行里", async () => {
		fit("a", 90);
		fit("b", 85);
		unfit("c");
		await mount("/s/t1").render();
		assert.deepEqual(rows(), ["a", "b"]);
		for (const gone of ["全部", "仅看符合", "隐藏不符"])
			assert.ok(!buttons().includes(gone), gone);
		await press("查看 1 人不符");
		assert.deepEqual(rows(), ["c"]);
		assert.match(text(), /1 人不符.*返回名单/);
		assert.match(text(), /只是挂名/);
		assert.equal(loads.at(-1), "t1:excluded");
		await press("返回名单");
		assert.deepEqual(rows(), ["a", "b"]);
	});

	test("一个不符的人都没有时，这份列表给出返回", async () => {
		fit("a");
		await mount("/s/t1?excluded=true").render();
		assert.match(text(), /没有不符的人/);
		await press("返回名单");
		assert.deepEqual(rows(), ["a"]);
	});
});

describe("重新核验", () => {
	const recheck = async (id: string) => {
		const open = host.querySelector<HTMLElement>(
			`[aria-label="查看${nameOf(id)}的匹配依据"]`,
		);
		assert.ok(open);
		await act(async () => open.click());
		await press("重新核验");
	};

	test("名单上的人重读后不符：移出名单并说明；从不符里找回来同样说明", async () => {
		fit("a");
		await mount("/s/t1").render();
		assert.match(text(), /符合 · 90/);
		await recheck("a");
		assert.partialDeepStrictEqual(request(0), {
			mode: "people",
			personIds: ["a"],
			force: true,
		});
		assert.ok(current.rechecking.has("a"));
		assert.match(text(), /符合 · 90/, "出结果前旧结论不动");
		assert.match(document.body.textContent ?? "", /正在重新核验…/);
		unfit("a");
		await send(0, progress({ done: 1, total: 1, excluded: 1 }));
		await finish(0);
		assert.deepEqual(rows(), []);
		assert.equal(current.rechecking.size, 0);
		assert.match(
			document.body.textContent ?? "",
			/重新核验后不符，已移出名单。/,
		);

		await press("查看 1 人不符");
		await recheck("a");
		fit("a", 85);
		await send(1, progress({ done: 1, total: 1, confirmed: 1 }));
		await finish(1);
		assert.deepEqual(rows(), []);
		assert.match(
			document.body.textContent ?? "",
			/重新核验后确认留下，已回到名单。/,
		);
		await press("返回名单");
		assert.match(text(), /符合 · 85/);
	});

	test("报出结果之后才断开：结论已经写进去了，照样取新名单、挪走选中，不提示失败", async () => {
		fit("a");
		fit("b");
		await mount("/s/cut-late").render();
		await act(async () => {
			picks.toggle("a");
			picks.toggle("b");
		});
		await recheck("a");
		unfit("a");
		await send(0, progress({ done: 1, total: 1, excluded: 1 }));
		assert.deepEqual(rows(), ["a", "b"], "还没收尾，名单不动");
		await cut(0);
		assert.deepEqual(rows(), ["b"]);
		assert.deepEqual([...picks.picked.keys()], ["b"]);
		assert.equal(current.rechecking.size, 0);
		const said = document.body.textContent ?? "";
		assert.match(said, /重新核验后不符，已移出名单。/);
		assert.doesNotMatch(said, /没能重新核验/);
	});

	test("没报出结果就断开：提示重试、选中的人不动，但名单照样取一次，以防结论其实写进去了", async () => {
		fit("a");
		await mount("/s/cut-early").render();
		await act(async () => picks.toggle("a"));
		await recheck("a");
		await send(0, progress({ total: 1 }));
		const before = loads.length;
		fit("a", 75);
		await cut(0);
		assert.equal(loads.length, before + 1);
		assert.match(text(), /符合 · 75/);
		assert.deepEqual([...picks.picked.keys()], ["a"]);
		assert.match(document.body.textContent ?? "", /没能重新核验，请重试。/);
	});

	test("自动刷新还在途时重核结束并断流，两次收尾只补取一次", async () => {
		fit("a");
		unread("b", "c");
		const held = Promise.withResolvers<void>();
		await mount("/s/shared", () => held.promise).render();
		await send(0, progress({ total: 3, done: 1, confirmed: 1 }));
		assert.equal(loads.length, 1, "缓存结论不触发重取");
		fit("b");
		await send(
			0,
			progress({ total: 3, done: 2, confirmed: 2, rosterChanged: true }),
		);
		await act(async () => current.reverifyPerson("a"));
		unfit("a");
		await send(1, progress({ total: 1, done: 1, excluded: 1 }));
		await finish(1);
		fit("c", 95);
		await cut(0);
		assert.equal(loads.length, 2);
		assert.ok(current.rechecking.has("a"));
		await act(async () => held.resolve());
		assert.equal(loads.length, 3);
		assert.deepEqual(rows(), ["c", "b"]);
		assert.equal(current.rechecking.size, 0);
		assert.equal(current.busy, false);
	});

	test("没成功时旧结论不动并提示；详情里也能发起，不影响正在进行的核验", async () => {
		fit("a");
		unread("b");
		await mount("/s/t1/p/a").render();
		assert.equal(request(0).mode, "frontier");
		await press("详情里重新核验");
		await press("详情里重新核验");
		assert.equal(requests.length, 2, "正在重读的人不重复发起");
		assert.deepEqual(request(1).personIds, ["a"]);
		await finish(1, 1);
		assert.match(document.body.textContent ?? "", /没能重新核验，请重试。/);
		assert.match(text(), /符合 · 90/);
		assert.equal(request(0).signal.aborted, false);
		assert.equal(current.busy, true);
	});
});

const upTo = (from: number, to: number) =>
	Array.from({ length: to - from }, (_, i) => from + i);
/** 接着看或自动核验：从 from 挑到 to，下次从 to 往后。 */
const windowOf = (from: number, to: number, queueHash = "同一批") => ({
	queueHash,
	cursor: to,
	picked: upTo(from, to),
});
/** 重试：只有点名的这几位，不带新位置。 */
const again = (...picked: number[]) => ({
	queueHash: "同一批",
	cursor: 0,
	picked,
});
const has = (label: string) => buttons().includes(label);

describe("重试、接着看与查看不符互不妨碍", () => {
	const crowd = Array.from({ length: VERIFY_FRONTIER + 200 }, (_, i) =>
		String(i).padStart(3, "0"),
	);
	/** 最前的一批里有一个人一直读不成。 */
	const stuckAt = (...ids: string[]) => {
		unread(...crowd);
		for (const id of crowd.slice(0, VERIFY_FRONTIER))
			if (!ids.includes(id)) unfit(id);
	};

	test("一个人没读成时三件事都做得了；重试只点名上次挑中的人，接着看从它后面开始", async () => {
		unread(...crowd);
		await mount("/s/stuck").render();
		await send(0, progress({ total: 150 }, windowOf(0, 150)));
		stuckAt("007");
		await finish(0, 1);
		assert.match(text(), /还有人没核验完/);
		for (const label of ["重试未完成", "接着看", "查看 149 人不符"])
			assert.ok(has(label), label);

		await press("接着看");
		assert.partialDeepStrictEqual(request(1), {
			mode: "more",
			after: 150,
			queueHash: "同一批",
		});
		await send(1, progress({ total: 150 }, windowOf(150, 300)));
		for (const id of crowd.slice(150, 300)) unfit(id);
		fit("160");
		await finish(1);
		assert.deepEqual(rows(), ["160"]);
		// 名单有人之后，同样三件事在表头上。
		for (const label of ["重试未完成", "接着看", "查看 298 人不符"])
			assert.ok(has(label), label);

		await press("重试未完成");
		assert.partialDeepStrictEqual(request(2), {
			mode: "retry",
			positions: upTo(0, 150),
			queueHash: "同一批",
		});
		await send(2, progress({ total: 1 }, again(7)));
		await cut(2);
		await press("重试未完成");
		assert.partialDeepStrictEqual(request(3), {
			mode: "retry",
			positions: [7],
		});
		await send(3, progress({ total: 1 }, again(7)));
		unfit("007");
		await finish(3);
		assert.ok(!has("重试未完成"));
		await press("接着看");
		assert.equal(request(4).after, 300, "重试不挪动接着看的位置");
		await send(4, progress({ total: 50 }, windowOf(300, 350)));
		for (const id of crowd.slice(300)) unfit(id);
		await finish(4);
		assert.ok(!has("接着看") && !has("重试未完成"));
	});

	test("离开再回来，位置还在；候选人换过一批后旧位置作废", async () => {
		stuckAt();
		await mount("/s/back").render();
		assert.equal(requests.length, 0);
		await press("接着看");
		assert.equal(request(0).after, undefined, "还没看过时不带位置");
		await send(0, progress({ total: 150 }, windowOf(150, 300)));
		await act(async () => root.unmount());
		assert.ok(request(0).signal.aborted);

		root = createRoot(host);
		await mount("/s/back").render();
		assert.equal(requests.length, 1, "不替用户接着往后看");
		await press("重试未完成");
		assert.partialDeepStrictEqual(request(1), {
			mode: "retry",
			positions: upTo(150, 300),
			queueHash: "同一批",
		});
		// 服务端发现候选人换过：这一批什么也不读，记下的位置随之作废。
		await send(1, progress({}, windowOf(0, 0, "换了一批")));
		await finish(1);
		assert.ok(!has("重试未完成"));
		await press("接着看");
		assert.partialDeepStrictEqual(request(2), {
			mode: "more",
			after: 0,
			queueHash: "换了一批",
		});

		// 换了筛选就是另一份名单，不沿用这里的位置。
		await act(async () => root.unmount());
		root = createRoot(host);
		await mount("/s/back?kind=external").render();
		await press("接着看");
		assert.equal(request(3).after, undefined);
	});

	test("一百五十人都没读成，接着看的第一百五十一人也没读成：重试先问他，再轮到前面的，谁都不会漏", async () => {
		const all = crowd.slice(0, VERIFY_FRONTIER + 1);
		unread(...all);
		await mount("/s/last").render();
		await send(0, progress({ total: 150 }, windowOf(0, 150)));
		await finish(0, 150);
		await press("接着看");
		assert.equal(request(1).after, 150);
		await send(1, progress({ total: 1 }, windowOf(150, 151)));
		await finish(1, 1);
		assert.ok(has("重试未完成"));
		assert.ok(!has("接着看"), "后面没有人了，读不成的都交给重试");

		await press("重试未完成");
		assert.deepEqual(request(2).positions, [150]);
		await send(2, progress({ total: 1 }, again(150)));
		await finish(2, 1);
		// 他又没成：下一次先轮到前面那一批，且一批不超过上限。
		await press("重试未完成");
		assert.deepEqual(request(3).positions, upTo(0, 150));
		await send(3, progress({ total: 150 }, again(...upTo(0, 150))));
		for (const id of all.slice(0, 150)) unfit(id);
		await finish(3);
		await press("重试未完成");
		assert.deepEqual(request(4).positions, [150], "他一直都还能重试");
		await send(4, progress({ total: 1 }, again(150)));
		fit("150");
		await finish(4);
		assert.deepEqual(rows(), ["150"]);
		assert.ok(!has("重试未完成") && !has("接着看"));
	});

	test("接着看跳过了已读完的人、只挑中最后一位：重试点名的就是他，不带中间那一段", async () => {
		unread(...crowd.slice(0, 300));
		for (const id of crowd.slice(0, 299)) unfit(id);
		await mount("/s/exact").render();
		await press("接着看");
		await send(
			0,
			progress(
				{ total: 1 },
				{ queueHash: "同一批", cursor: 300, picked: [299] },
			),
		);
		await finish(0, 1);
		// 中间的人后来又变回没读完，也不会被这次重试带上。
		unread(...crowd.slice(150, 299));
		await press("重试未完成");
		assert.partialDeepStrictEqual(request(1), {
			mode: "retry",
			positions: [299],
			queueHash: "同一批",
		});
		assert.equal("start" in request(1) || "end" in request(1), false);
	});

	test("中途断流也最后取一次名单：断开前读完的人不必等下一次刷新", async () => {
		unread("a", "b");
		await mount("/s/cut").render();
		await send(0, progress({ total: 2 }, windowOf(0, 2)));
		assert.equal(loads.length, 1);
		// 结论已经落盘，进度还没来得及报就断了。
		fit("a");
		await cut(0);
		assert.equal(loads.length, 2);
		assert.deepEqual(rows(), ["a"]);
		assert.ok(has("重试未完成"));
	});
});

describe("打开着的人始终跟得上", () => {
	test("排到没加载的后面、重读后换到不符：详情照样有最新结论，能再重新核验，不重取档案、不动名单", async () => {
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
			await refreshRoute(page.router, "/s/$turnId");
		});
		assert.deepEqual(rows(), ["b"]);
		assert.deepEqual(matchLoads, ["a"]);
		const shown = () => host.querySelector("#exp-1")?.textContent ?? "";
		assert.match(shown(), /重新读过/);

		await press("详情里重新核验");
		judged.set("a", { verdict: "unfit", reason: "只是挂名" });
		await send(0, progress({ done: 1, total: 1, excluded: 1 }));
		await finish(0);
		assert.match(shown(), /只是挂名/);
		assert.deepEqual(rows(), ["b"]);
		assert.ok(has("详情里重新核验"), "还能再要求一次");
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
			await refreshRoute(page.router, "/s/$turnId");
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
		assert.ok(!has("详情里重新核验"));

		matchBroken = false;
		await act(async () => {
			await refreshRoute(page.router, "/s/$turnId");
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

describe("选中的人只算眼前这份名单", () => {
	test("名单与不符的人各选各的；重新核验后离开名单的人不再算选中", async () => {
		fit("a");
		fit("b");
		unfit("c");
		await mount("/s/picks").render();
		await act(async () => {
			picks.toggle("a");
			picks.toggle("b");
		});
		assert.deepEqual([...picks.picked.keys()], ["a", "b"]);
		await press("查看 1 人不符");
		assert.deepEqual([...picks.picked.keys()], []);
		await act(async () => picks.toggle("c"));
		await press("返回名单");
		assert.deepEqual([...picks.picked.keys()], ["a", "b"]);

		await act(async () => current.reverifyPerson("a"));
		unfit("a");
		await send(0, progress({ done: 1, total: 1, excluded: 1 }));
		await finish(0);
		assert.deepEqual(rows(), ["b"]);
		assert.deepEqual([...picks.picked.keys()], ["b"]);
		await press("查看 2 人不符");
		assert.deepEqual([...picks.picked.keys()], ["c"]);
	});

	test("重新核验在收到进度前断流：已落盘移出名单的人刷新后不再留在选中里", async () => {
		fit("a");
		fit("b");
		await mount("/s/picks-cut").render();
		await act(async () => {
			picks.toggle("a");
			picks.toggle("b");
		});
		assert.deepEqual([...picks.picked.keys()], ["a", "b"]);

		await act(async () => current.reverifyPerson("a"));
		// 服务端已把 a 写成不符，但进度还没送到就断流。
		unfit("a");
		await cut(0);
		assert.deepEqual(rows(), ["b"]);
		assert.deepEqual([...picks.picked.keys()], ["b"]);
	});

	test("单页只显示一人时早断流：被别人挤到第二页但仍确认的人保留选中", async () => {
		fit("a", 90);
		fit("b", 80);
		limit = 1;
		await mount("/s/picks-paged").render();
		assert.deepEqual(rows(), ["a"]);
		await act(async () => picks.toggle("a"));
		assert.deepEqual([...picks.picked.keys()], ["a"]);

		await act(async () => current.reverifyPerson("a"));
		// b 分数超过 a 把 a 挤出首屏，但 a 仍是确认状态。
		fit("b", 95);
		fit("a", 85);
		await cut(0);
		assert.deepEqual(rows(), ["b"]);
		assert.deepEqual([...picks.picked.keys()], ["a"]);
	});

	test("在不符列表勾选后切回名单并从详情重核早断流：已改判确认的人不再留在不符的选中里", async () => {
		fit("b", 90);
		unfit("a");
		const page = mount("/s/picks-opp?excluded=true");
		await page.render();
		await act(async () => picks.toggle("a"));
		assert.deepEqual([...picks.picked.keys()], ["a"]);

		await act(async () => {
			await page.router.navigate({
				to: "/s/$turnId/p/$personId",
				params: { turnId: "picks-opp", personId: "a" },
				search: {},
			} as never);
		});
		await press("详情里重新核验");
		// 服务端已把 a 改为确认，但进度未到即断流。
		fit("a", 85);
		await cut(0);
		await press("查看 0 人不符").catch(() => {});
		await act(async () => {
			await page.router.navigate({
				to: "/s/$turnId",
				params: { turnId: "picks-opp" },
				search: { excluded: true },
			} as never);
		});
		assert.deepEqual([...picks.picked.keys()], []);
	});
});
