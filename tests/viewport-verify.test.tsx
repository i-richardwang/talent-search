import "./dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import type { Root } from "react-dom/client";
import type { SearchFilters } from "#/kernel/search/params";
import type { RankedResult, SearchOutcome } from "#/kernel/search/result";
import type {
	Assessment,
	PersonVerification,
	VerifyStreamEvent,
} from "#/kernel/search/verification";
import { claim as claimed } from "./conditions";
import { evidence, experience } from "./rows";

const { act, use } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MotionGlobalConfig } = await import("motion/react");
MotionGlobalConfig.skipAnimations = true;
const { useRouter } = await import("@tanstack/react-router");
const { Routed } = await import("../scripts/design-system/preview/routed");
const { OUTCOME, RESULTS } = await import(
	"../scripts/design-system/preview/samples/people"
);
const { useViewportVerify, mergeVerification, SearchResultContext } =
	await import("#/routes/s/$turnId/-lib/viewport-verify");
const { usePicks } = await import("#/routes/s/$turnId/-lib/picks");
const { ResultList } = await import(
	"#/routes/s/$turnId/-components/result-list"
);
const { timelineVerification } = await import(
	"#/routes/s/$turnId/-components/person"
);
const { Timeline } = await import("#/components/person-career");

const claim = {
	...claimed("研发"),
	id: "one",
	seek: { patterns: ["研发"], criterion: "主导研发" },
};
function verdict(
	id: string,
	status: Assessment = "pending",
): PersonVerification {
	return {
		personId: id,
		status,
		claims: [
			{
				conditionId: claim.id,
				mode: "must",
				status,
				complete: status !== "pending",
				experienceId: status === "pending" ? null : 1,
				score: status === "fit" ? 92 : status === "borderline" ? 62 : null,
				quote: status === "fit" ? "主导研发工具链" : null,
				reason:
					status === "fit"
						? "负责从设计到交付"
						: status === "borderline"
							? "职责范围有限"
							: null,
			},
		],
	};
}
function search(n: number): Extract<SearchOutcome, { order: "evidence" }> {
	const sample = RESULTS[0];
	assert.ok(sample);
	return {
		...OUTCOME,
		order: "evidence",
		claims: [claim],
		verifiable: true,
		total: n,
		empty: null,
		results: Array.from({ length: n }, (_, i) => {
			const personId = `v${i}`;
			return {
				...sample,
				person: { ...sample.person, personId, name: `合成人选${i}` },
				verification: verdict(personId),
				evidence: [evidence()],
				basis: [{ segments: 1, months: 12, endDate: null }],
			};
		}),
	};
}
type RequestRecord = {
	turnId: string;
	personIds: string[];
	filters: SearchFilters;
	force?: boolean;
	signal: AbortSignal;
	stream: ReadableStreamDefaultController<Uint8Array>;
};
const requests: RequestRecord[] = [];
const original = globalThis.fetch;
const NativeObserver = globalThis.IntersectionObserver;
class ViewportObserver {
	static current: ViewportObserver | undefined;
	readonly watched = new Set<Element>();
	constructor(
		readonly notify: (entries: IntersectionObserverEntry[]) => void,
		readonly options: IntersectionObserverInit,
	) {
		ViewportObserver.current = this;
	}
	observe(row: Element) {
		this.watched.add(row);
	}
	unobserve(row: Element) {
		this.watched.delete(row);
	}
	scroll(ids: readonly string[], isIntersecting = true) {
		this.notify(
			[...this.watched]
				.filter((row) =>
					ids.includes((row as HTMLElement).dataset.personId ?? ""),
				)
				.map(
					(target) => ({ target, isIntersecting }) as IntersectionObserverEntry,
				),
		);
	}
}
/** 默认按不支持视口观察的浏览器跑；需要视口的用例自己装上可控的观察器。 */
function watchViewport() {
	Object.assign(globalThis, { IntersectionObserver: ViewportObserver });
	return () => {
		const observer = ViewportObserver.current;
		assert.ok(observer, "名单还没有建立视口观察");
		return observer;
	};
}
const settled = () => new Promise((done) => setTimeout(done, 160));
let host: HTMLElement;
let root: Root;
let reject = false;
beforeEach(() => {
	Reflect.deleteProperty(globalThis, "IntersectionObserver");
	ViewportObserver.current = undefined;
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	requests.length = 0;
	reject = false;
	Object.assign(globalThis, {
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
			return { status: reject ? 503 : 200, body };
		},
	});
});
afterEach(async () => {
	await act(async () => root.unmount());
	Object.assign(globalThis, {
		fetch: original,
		IntersectionObserver: NativeObserver,
	});
	document.body.innerHTML = "";
});
function request(i: number) {
	const r = requests[i];
	assert.ok(r, `缺少第 ${i + 1} 次请求`);
	return r;
}
function send(i: number, ...events: VerifyStreamEvent[]) {
	const { stream } = request(i);
	const bytes = new TextEncoder().encode(
		events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""),
	);
	stream.enqueue(bytes.slice(0, 5));
	stream.enqueue(bytes.slice(5, Math.floor(bytes.length / 2)));
	stream.enqueue(bytes.slice(Math.floor(bytes.length / 2)));
}
const frame = (result: PersonVerification): VerifyStreamEvent => ({
	type: "person",
	result,
	segments: result.claims.flatMap((c) =>
		c.experienceId === null || c.status === "pending" || c.status === "absent"
			? []
			: [
					{
						conditionId: c.conditionId,
						experienceId: c.experienceId,
						result: {
							verdict: c.status,
							score: c.score,
							quote: c.quote,
							reason: c.reason,
						},
					},
				],
	),
});
const live = (event: VerifyStreamEvent) => {
	assert.equal(event.type, "person");
	return { verification: event.result, segments: event.segments };
};
function finish(i: number) {
	send(i, {
		type: "done",
		cached: 0,
		verified: request(i).personIds.length,
		failed: 0,
	});
	request(i).stream.close();
}
let view: ReturnType<typeof useViewportVerify>;
function Probe({
	turnId,
	outcome,
	available = true,
	filters,
	personId,
	rows = [],
}: {
	turnId: string;
	outcome: SearchOutcome;
	available?: boolean;
	filters?: SearchFilters;
	personId?: string;
	rows?: readonly string[];
}) {
	view = useViewportVerify(turnId, outcome, available, filters, personId);
	return rows.map((id) => (
		<div key={id} data-person-id={id} ref={view.controls?.observe} />
	));
}
test("按条件和经历双重匹配，保持原列表和其他条件的证据", () => {
	const first = search(1).results[0] as RankedResult;
	first.evidence.push(
		evidence({ conditionId: "two" }),
		evidence({ experienceId: 2 }),
	);
	const merged = mergeVerification(first, live(frame(verdict("v0", "fit"))));
	assert.deepEqual(
		merged.evidence.map((e) => e.verdict),
		["fit", null, null],
	);
	assert.equal(merged.evidence[0]?.quote, "主导研发工具链");
	assert.equal(merged.evidence[0]?.matchScore, 92);
	assert.equal(first.evidence[0]?.verdict, null);
	assert.equal(
		mergeVerification(first, live(frame(verdict("other", "unfit")))),
		first,
	);
});
test("流里每一段的结论都落到对应证据上，不只落在代表段", () => {
	const first = search(1).results[0] as RankedResult;
	first.evidence.push(
		evidence({ experienceId: 2 }),
		evidence({ experienceId: 3 }),
	);
	const shown = verdict("v0", "fit");
	const merged = mergeVerification(first, {
		verification: shown,
		segments: [
			{
				conditionId: claim.id,
				experienceId: 1,
				result: {
					verdict: "fit",
					score: 92,
					quote: "主导研发工具链",
					reason: null,
				},
			},
			{
				conditionId: claim.id,
				experienceId: 2,
				result: {
					verdict: "borderline",
					score: 40,
					quote: null,
					reason: "只参与过评审",
				},
			},
			{
				conditionId: claim.id,
				experienceId: 3,
				result: {
					verdict: "unfit",
					score: null,
					quote: null,
					reason: "与研发无关",
				},
			},
		],
	});
	assert.deepEqual(
		merged.evidence.map((e) => [
			e.experienceId,
			e.verdict,
			e.matchScore,
			e.reason,
		]),
		[
			[1, "fit", 92, null],
			[2, "borderline", 40, "只参与过评审"],
			[3, "unfit", null, "与研发无关"],
		],
	);
	assert.equal(merged.verification, shown);
});
test("首批只看前十五人，逐帧叠加不重排，按需最多二十五人，切换与卸载中止", async () => {
	const outcome = search(45);
	const ids = outcome.results.map((r) => r.person.personId);
	await act(async () => root.render(<Probe turnId="a" outcome={outcome} />));
	assert.deepEqual(request(0).personIds, ids.slice(0, 15));
	await act(async () =>
		send(0, frame(verdict("v9", "fit")), frame(verdict("v1", "unfit"))),
	);
	assert.equal(view.merged?.[9]?.verification.status, "fit");
	assert.deepEqual(
		view.visible.results.map((r) => r.person.personId),
		ids,
	);
	assert.equal(view.controls?.busy.size, 13);
	await act(async () => {
		send(
			0,
			...ids
				.slice(0, 15)
				.filter((id) => id !== "v1" && id !== "v9")
				.map((id) => frame(verdict(id, "fit"))),
		);
		finish(0);
	});
	assert.equal(requests.length, 1);
	assert.equal(view.controls?.more, 30, "按钮报的是真实还没核验的人数");
	await act(async () => {
		void view.controls?.verifyMore();
	});
	assert.deepEqual(request(1).personIds, ids.slice(15, 40));
	assert.equal(view.controls?.more, 5);
	await act(async () => root.render(<Probe turnId="b" outcome={outcome} />));
	assert.ok(request(1).signal.aborted);
	assert.equal(request(2).turnId, "b");
	assert.equal(view.merged?.[9]?.verification.status, "pending");
	await act(async () => root.render(null));
	assert.ok(request(2).signal.aborted);
});
test("跳过缓存与失败行，断流和服务不可用时名单保留，可按人或按批重试", async () => {
	const outcome = search(4);
	const first = outcome.results[0];
	assert.ok(first);
	first.verification = verdict("v0", "fit");
	await act(async () =>
		root.render(<Probe turnId="a" outcome={outcome} available={false} />),
	);
	assert.equal(requests.length, 0);
	await act(async () => root.render(<Probe turnId="a" outcome={outcome} />));
	assert.deepEqual(request(0).personIds, ["v1", "v2", "v3"]);
	await act(async () => {
		send(
			0,
			frame(verdict("v2", "fit")),
			frame({ ...verdict("v3"), failed: true }),
		);
		request(0).stream.close();
	});
	assert.equal(view.controls?.failures, 2);
	assert.equal(view.merged?.[2]?.verification.status, "fit");
	reject = true;
	await act(async () => {
		await view.controls?.retryPerson("v1");
	});
	assert.deepEqual(request(1).personIds, ["v1"]);
	assert.equal(view.visible.results.length, 4);
	assert.equal(view.controls?.failures, 2);
	reject = false;
	await act(async () => {
		void view.controls?.retryFailed();
	});
	assert.deepEqual(request(2).personIds, ["v1", "v3"]);
	await act(async () => {
		send(2, frame(verdict("v1", "fit")), frame(verdict("v3", "unfit")));
		finish(2);
	});
	assert.equal(view.controls?.failures, 0);
	assert.equal(requests.length, 3);
});
function Career() {
	const result = use(SearchResultContext);
	if (!result) return null;
	return (
		<Timeline
			counted={new Set([1])}
			rows={[experience(), experience({ id: 2 })]}
			verification={timelineVerification(
				result.evidence,
				result.verification,
				new Map([[claim.id, claim.label]]),
			)}
		/>
	);
}
test("纯必须条件名单与时间线同步，筛选和全选只操作可见行，全程无路由刷新", async () => {
	const outcome = search(4);
	let selected: string[] = [];
	let invalidated = 0;
	function Workbench() {
		const router = useRouter();
		router.invalidate = async () => {
			invalidated++;
		};
		const { controls, merged, visible } = useViewportVerify("a", outcome, true);
		const picks = usePicks("a", visible, controls?.filter !== "all");
		selected = [...picks.picked.keys()];
		return (
			<>
				<ResultList
					outcome={visible}
					verification={controls}
					onEditQuery={() => {}}
					loaded={4}
					canMore={false}
					growing={false}
					onMore={() => {}}
					turnId="a"
					picks={picks}
					spec={{ conditions: [claim] }}
					personId="v0"
					wait={null}
					composer="sentence"
					onChange={() => {}}
					onReviseQuery={() => {}}
					failure={null}
				/>
				<SearchResultContext value={merged?.[0]}>
					<Career />
				</SearchResultContext>
			</>
		);
	}
	await act(async () =>
		root.render(
			<Routed url="/s/a">
				<Workbench />
			</Routed>,
		),
	);
	const rows = () => [...host.querySelectorAll("[data-person-id]")];
	const click = async (text: string) => {
		const btn = [...host.querySelectorAll("button")].find(
			(b) => b.textContent === text,
		);
		assert.ok(btn, text);
		await act(async () => btn.click());
	};
	assert.match(host.textContent ?? "", /正在核验/);
	await act(async () => {
		send(
			0,
			frame(verdict("v0", "fit")),
			frame(verdict("v1", "borderline")),
			frame(verdict("v2", "unfit")),
			frame({ ...verdict("v3"), failed: true }),
		);
		finish(0);
	});
	assert.match(rows()[0]?.textContent ?? "", /主导研发工具链/);
	assert.match(rows()[0]?.textContent ?? "", /符合 · 92/);
	assert.match(rows()[1]?.textContent ?? "", /边界待看/);
	assert.match(rows()[1]?.textContent ?? "", /职责范围有限/);
	assert.match(rows()[2]?.textContent ?? "", /不符/);
	assert.match(rows()[3]?.textContent ?? "", /核验失败/);
	assert.match(
		host.querySelector("#exp-1")?.textContent ?? "",
		/主导研发工具链.*负责从设计到交付/,
	);
	assert.doesNotMatch(
		host.querySelector("#exp-2")?.textContent ?? "",
		/主导研发工具链/,
	);
	const open = host.querySelector<HTMLElement>(
		'[aria-label="查看合成人选0的匹配依据"]',
	);
	assert.ok(open);
	await act(async () => open.click());
	const popup = document.querySelector(".ui-popover-popup");
	assert.match(
		popup?.textContent ?? "",
		/研发.*符合 · 92.*主导研发工具链.*负责从设计到交付/,
	);
	await act(async () => open.click());
	await click("隐藏不符");
	assert.equal(rows().length, 3);
	const all = host.querySelector<HTMLElement>('[aria-label="全选这 3 人"]');
	assert.ok(all);
	await act(async () => all.click());
	assert.deepEqual(selected, ["v0", "v1", "v3"]);
	await click("仅看符合");
	assert.equal(rows().length, 1);
	assert.deepEqual(selected, ["v0"]);
	await click("全部");
	assert.equal(rows().length, 4);
	await click("重试");
	assert.deepEqual(request(1).personIds, ["v3"]);
	assert.equal(invalidated, 0);
});

test("同轮次重读时服务端已完成的结论取代旧失败标记", async () => {
	reject = true;
	await act(async () => root.render(<Probe turnId="a" outcome={search(2)} />));
	assert.equal(view.controls?.failures, 2);
	const refreshed = search(2);
	for (const r of refreshed.results)
		r.verification = verdict(r.person.personId, "fit");
	await act(async () => root.render(<Probe turnId="a" outcome={refreshed} />));
	assert.equal(view.controls?.failures, 0);
	assert.ok(
		view.merged?.every(
			(r) => r.verification.status === "fit" && !r.verification.failed,
		),
	);
	assert.equal(requests.length, 1);
});

test("行进入视口附近才核验：滚动停稳后合批，离开的不发，超过上限分批", async () => {
	const observer = watchViewport();
	const outcome = search(45);
	const ids = outcome.results.map((r) => r.person.personId);
	await act(async () =>
		root.render(<Probe turnId="a" outcome={outcome} rows={ids} />),
	);
	assert.deepEqual(observer().options, {
		rootMargin: "200px 0px",
		scrollMargin: "200px 0px",
	});
	assert.equal(observer().watched.size, 45);
	await act(async () => {
		await settled();
	});
	assert.equal(requests.length, 0, "没有行进入视口就不核验");
	await act(async () => {
		observer().scroll(ids.slice(0, 12));
		observer().scroll(ids.slice(0, 4), false);
		observer().scroll(ids.slice(12, 18));
	});
	assert.equal(requests.length, 0, "滚动途中不发请求");
	await act(async () => {
		await settled();
	});
	assert.equal(requests.length, 1);
	assert.deepEqual(request(0).personIds, ids.slice(4, 18));
	await act(async () => {
		observer().scroll(ids.slice(4, 45));
		await settled();
	});
	assert.deepEqual(
		requests.slice(1).map((r) => r.personIds),
		[ids.slice(18, 43), ids.slice(43, 45)],
		"已在核验的人不重发，其余按每次上限分批",
	);
});

test("打开详情的人不等滚动，立刻单独核验", async () => {
	watchViewport();
	const outcome = search(45);
	await act(async () => root.render(<Probe turnId="a" outcome={outcome} />));
	assert.equal(requests.length, 0);
	await act(async () =>
		root.render(<Probe turnId="a" outcome={outcome} personId="v30" />),
	);
	assert.deepEqual(request(0).personIds, ["v30"]);
	await act(async () => {
		send(0, frame(verdict("v30", "fit")));
		finish(0);
	});
	assert.equal(view.merged?.[30]?.verification.status, "fit");
	assert.equal(requests.length, 1, "已有结论的人不再重复核验");
});

test("切筛选立刻中止旧流并清空进行中状态，新请求带上当前筛选，旧结论不叠到新名单", async () => {
	const all = search(3);
	await act(async () => root.render(<Probe turnId="a" outcome={all} />));
	assert.deepEqual(request(0).filters, {});
	await act(async () => send(0, frame(verdict("v0", "fit"))));
	assert.equal(view.merged?.[0]?.verification.status, "fit");
	assert.equal(view.controls?.busy.size, 2);

	await act(async () => view.controls?.abort());
	assert.ok(request(0).signal.aborted, "点击筛选的当下就中止，不等新名单回来");
	assert.equal(view.controls?.busy.size, 0);
	assert.equal(view.controls?.failures, 0, "被中止的人不算核验失败");

	const filters: SearchFilters = { kind: "external" };
	const narrowed = search(2);
	await act(async () =>
		root.render(<Probe turnId="a" outcome={narrowed} filters={filters} />),
	);
	assert.deepEqual(request(1).filters, filters);
	assert.deepEqual(request(1).personIds, ["v0", "v1"]);
	assert.equal(
		view.merged?.[0]?.verification.status,
		"pending",
		"旧筛选下的结论不沿用，由新筛选下的核验重新给出",
	);
	await act(async () => {
		send(1, frame(verdict("v0", "unfit")), frame(verdict("v1", "fit")));
		finish(1);
	});
	assert.deepEqual(
		view.merged?.map((r) => r.verification.status),
		["unfit", "fit"],
	);
});

test("只有加分项要核验时：没加到分的人不标不符、不置灰，隐藏不符时保留，未命中的加分项列在未命中", async () => {
	const base = { ...claimed("研发"), id: "base" };
	const bonus = {
		...claimed("出海", { mode: "boost" }),
		id: "bonus",
		seek: { patterns: ["出海"], criterion: "做过出海业务" },
	};
	const outcome = search(3);
	outcome.claims = [base, bonus];
	const shapes = [
		{ status: "fit", claim: "fit", experienceId: 1 },
		{ status: "neutral", claim: "absent", experienceId: null },
		{ status: "neutral", claim: "unfit", experienceId: 1 },
	] as const;
	outcome.results.forEach((r, i) => {
		const shape = shapes[i];
		assert.ok(shape);
		const hit = shape.claim !== "absent";
		r.evidence = [
			evidence({ conditionId: base.id, claim: 0 }),
			...(hit
				? [
						evidence({
							conditionId: bonus.id,
							claim: 1,
							verdict: shape.claim,
							reason: shape.claim === "unfit" ? "只是提到出海" : null,
						}),
					]
				: []),
		];
		r.basis = [
			{ segments: 1, months: 12, endDate: null },
			...(hit ? [{ segments: 1, months: 12, endDate: null }] : []),
		];
		r.verification = {
			personId: r.person.personId,
			status: shape.status,
			claims: [
				{
					conditionId: bonus.id,
					mode: "boost",
					status: shape.claim,
					complete: true,
					experienceId: shape.experienceId,
					score: shape.claim === "fit" ? 88 : null,
					quote: shape.claim === "fit" ? "负责东南亚市场开拓" : null,
					reason: shape.claim === "unfit" ? "只是提到出海" : null,
				},
			],
		};
	});
	function Workbench() {
		const { controls, visible } = useViewportVerify("a", outcome, true);
		const picks = usePicks("a", visible, controls?.filter !== "all");
		return (
			<ResultList
				outcome={visible}
				verification={controls}
				onEditQuery={() => {}}
				loaded={3}
				canMore={false}
				growing={false}
				onMore={() => {}}
				turnId="a"
				picks={picks}
				spec={{ conditions: [base, bonus] }}
				personId={undefined}
				wait={null}
				composer="sentence"
				onChange={() => {}}
				onReviseQuery={() => {}}
				failure={null}
			/>
		);
	}
	await act(async () =>
		root.render(
			<Routed url="/s/a">
				<Workbench />
			</Routed>,
		),
	);
	assert.equal(requests.length, 0, "都已有结论，不再发起核验");
	const rows = () =>
		[...host.querySelectorAll<HTMLElement>("[data-person-id]")].map((row) => ({
			id: row.dataset.personId,
			text: row.textContent ?? "",
			dimmed: row.className.includes("opacity-65"),
		}));
	const press = async (text: string) => {
		const button = [...host.querySelectorAll("button")].find(
			(b) => b.textContent === text,
		);
		assert.ok(button, text);
		await act(async () => button.click());
	};
	assert.match(rows()[0]?.text ?? "", /符合 · 88/);
	for (const row of rows().slice(1)) {
		assert.doesNotMatch(row.text, /不符|待核验/);
		assert.equal(row.dimmed, false);
	}
	const open = host.querySelector<HTMLElement>(
		'[aria-label="命中 1 条，共 2 条，查看合成人选1的匹配依据"]',
	);
	assert.ok(open, "没加到分的人只报命中几条");
	await act(async () => open.click());
	assert.match(
		document.querySelector(".ui-popover-popup")?.textContent ?? "",
		/未命中.*出海/,
	);
	await act(async () => open.click());
	await press("隐藏不符");
	assert.deepEqual(
		rows().map((r) => r.id),
		["v0", "v1", "v2"],
	);
	await press("仅看符合");
	assert.deepEqual(
		rows().map((r) => r.id),
		["v0"],
	);
});

test("已有结论的人可以要求重新核验：新结论直接盖到名单上，失败保留旧结论并可重试，全程无路由刷新", async () => {
	const outcome = search(2);
	const first = outcome.results[0];
	assert.ok(first);
	first.verification = verdict("v0", "fit");
	first.evidence = [
		evidence({
			conditionId: claim.id,
			verdict: "fit",
			matchScore: 92,
			quote: "主导研发工具链",
			reason: "负责从设计到交付",
		}),
	];
	let invalidated = 0;
	function Workbench() {
		const router = useRouter();
		router.invalidate = async () => {
			invalidated++;
		};
		const { controls, visible } = useViewportVerify("a", outcome, true);
		const picks = usePicks("a", visible, controls?.filter !== "all");
		return (
			<ResultList
				outcome={visible}
				verification={controls}
				onEditQuery={() => {}}
				loaded={2}
				canMore={false}
				growing={false}
				onMore={() => {}}
				turnId="a"
				picks={picks}
				spec={{ conditions: [claim] }}
				personId={undefined}
				wait={null}
				composer="sentence"
				onChange={() => {}}
				onReviseQuery={() => {}}
				failure={null}
			/>
		);
	}
	await act(async () =>
		root.render(
			<Routed url="/s/a">
				<Workbench />
			</Routed>,
		),
	);
	const rows = () => [...host.querySelectorAll("[data-person-id]")];
	const popup = () => document.querySelector(".ui-popover-popup");
	const toggle = async (name: string) => {
		const open = host.querySelector<HTMLElement>(
			`[aria-label="查看${name}的匹配依据"]`,
		);
		assert.ok(open, name);
		await act(async () => open.click());
	};
	const press = async (text: string) => {
		const button = [...document.querySelectorAll("button")].find(
			(b) => b.textContent === text,
		);
		assert.ok(button, text);
		await act(async () => button.click());
	};
	assert.deepEqual(request(0).personIds, ["v1"], "已有完整结论的人不自动核验");

	// 还没核验完的人没有这个操作。
	await toggle("合成人选1");
	assert.doesNotMatch(popup()?.textContent ?? "", /重新核验/);
	await toggle("合成人选1");

	await toggle("合成人选0");
	assert.match(popup()?.textContent ?? "", /符合 · 92.*重新核验/);
	await press("重新核验");
	assert.deepEqual(request(1).personIds, ["v0"]);
	assert.equal(request(1).force, true);
	assert.equal(request(0).force, undefined);
	assert.match(popup()?.textContent ?? "", /正在重新核验…/);
	assert.match(rows()[0]?.textContent ?? "", /符合 · 92/, "出结果前旧结论不动");

	const revised: PersonVerification = {
		...verdict("v0", "unfit"),
		claims: [
			{
				...(verdict("v0", "unfit")
					.claims[0] as PersonVerification["claims"][0]),
				reason: "只是挂名",
			},
		],
	};
	await act(async () => {
		send(1, frame(revised));
		finish(1);
	});
	assert.match(rows()[0]?.textContent ?? "", /不符/);
	assert.doesNotMatch(rows()[0]?.textContent ?? "", /符合 · 92/);
	assert.match(popup()?.textContent ?? "", /只是挂名/);
	assert.doesNotMatch(popup()?.textContent ?? "", /正在重新核验/);
	assert.doesNotMatch(popup()?.textContent ?? "", /主导研发工具链/);

	// 重新核验中途断流：旧结论保留，按人重试仍是重新核验。
	await press("重新核验");
	assert.equal(request(2).force, true);
	await act(async () => request(2).stream.close());
	assert.match(rows()[0]?.textContent ?? "", /不符.*核验失败/);
	await press("重试");
	assert.deepEqual(request(3).personIds, ["v0"]);
	assert.equal(request(3).force, true);
	await act(async () => {
		send(3, frame(verdict("v0", "fit")));
		finish(3);
	});
	assert.match(rows()[0]?.textContent ?? "", /符合 · 92/);
	assert.doesNotMatch(rows()[0]?.textContent ?? "", /核验失败/);
	assert.equal(invalidated, 0);
});
