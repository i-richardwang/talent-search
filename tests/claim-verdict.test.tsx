import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { PersonData } from "#/components/person-detail";
import {
	type ClaimVerification,
	canRecheck,
	type PersonVerification,
	personStatusOf,
} from "#/kernel/search/verification";
import {
	ClaimExcerpt,
	ClaimProgress,
} from "#/routes/s/$turnId/-components/claim-evidence";
import { Person } from "#/routes/s/$turnId/-components/person";
import type { ClaimLine } from "#/routes/s/$turnId/-lib/claim-lines";
import { Routed } from "../scripts/design-system/preview/routed";
import {
	SAMPLE_EXTERNAL_PERSON,
	SAMPLE_OWNER,
	SAMPLE_PERSON_LISTS,
	SAMPLE_SOURCES,
	SAMPLE_TODAY,
} from "../scripts/design-system/preview/samples/person";
import { claim } from "./conditions";
import { visibleText } from "./render";
import { evidence } from "./rows";

const of = (
	mode: ClaimVerification["mode"],
	status: ClaimVerification["status"],
	over: Partial<ClaimVerification> = {},
): ClaimVerification => ({
	conditionId: over.conditionId ?? mode,
	mode,
	status,
	complete: status !== "pending",
	score: null,
	quote: null,
	reason: null,
	experienceId: status === "absent" || status === "pending" ? null : 1,
	...over,
});
const person = (...claims: ClaimVerification[]): PersonVerification => ({
	personId: "T0001",
	status: personStatusOf(claims),
	claims,
});

const line = (id: string, mode: "must" | "boost"): ClaimLine => ({
	claim: { ...claim(id, { mode, criterion: `真的${id}` }), id },
	found: {
		evidence: evidence({ conditionId: id }),
		basis: { months: 24, endDate: null, segments: 1 },
	},
});

const html = (verification: PersonVerification, lines: ClaimLine[] = []) =>
	renderToStaticMarkup(
		<ClaimProgress lines={lines} name="合成人选" verification={verification} />,
	);
const row = (...args: Parameters<typeof html>) => visibleText(html(...args));
const excerptOf = (verification: PersonVerification) =>
	visibleText(
		renderToStaticMarkup(<ClaimExcerpt verification={verification} />),
	);
/** 详情页眉那一行：不含下面的档案。 */
function header(verification: PersonVerification, onReverify?: () => void) {
	const data: PersonData = {
		person: SAMPLE_EXTERNAL_PERSON,
		owner: SAMPLE_OWNER,
		educations: [],
		interviews: [],
		timeline: [],
		sources: SAMPLE_SOURCES,
		touches: [],
		lists: SAMPLE_PERSON_LISTS,
	};
	return visibleText(
		renderToStaticMarkup(
			<Routed url="/s/t1/p/T0001">
				<Person
					data={data}
					evidence={[]}
					onReverify={onReverify}
					today={SAMPLE_TODAY}
					turnIds={[]}
					verification={verification}
				/>
			</Routed>,
		),
	);
}

describe("名单行与详情页眉写同样的结论", () => {
	test("必须项满分、排除项拿不准：仍写符合与原分数，另挂「排除项待确认」", () => {
		const doubted = person(
			of("must", "fit", { score: 100, quote: "主导平台建设" }),
			of("exclude", "borderline", { score: 40, reason: "可能是代班" }),
		);
		assert.equal(doubted.status, "borderline");
		for (const text of [row(doubted), header(doubted)]) {
			assert.match(text, /符合 · 100/);
			assert.match(text, /排除项待确认/);
			assert.doesNotMatch(text, /边界待看/);
		}
		const clear = person(
			of("must", "fit", { score: 100 }),
			of("exclude", "unfit"),
		);
		for (const text of [row(clear), header(clear)]) {
			assert.match(text, /符合 · 100/);
			assert.doesNotMatch(text, /排除项待确认/);
		}
	});

	test("只有排除项拿不准时不硬给结论，只挂提醒；不拿加分项的低分写成「符合 · 5」", () => {
		const only = person(of("exclude", "borderline", { score: 40 }));
		assert.equal(row(only), "排除项待确认");
		const mixed = person(
			of("exclude", "unfit"),
			of("boost", "borderline", { score: 5 }),
		);
		for (const text of [row(mixed), header(mixed)]) {
			assert.match(text, /符合/);
			assert.doesNotMatch(text, /符合 · /);
		}
	});

	test("没踩过排除项、也没有别的可看：只写结论，点不开一个空的说明", () => {
		const absent = person(of("exclude", "absent"));
		assert.equal(row(absent), "符合");
		assert.doesNotMatch(html(absent), /<button/);
	});

	test("加分项读过不符的人：不算命中一条，仍能要求重新核验", () => {
		const neutral = person(of("boost", "unfit", { reason: "只是挂名" }));
		assert.equal(neutral.status, "neutral");
		const text = row(neutral, [line("boost", "boost")]);
		assert.match(text, /0\/1/);
		assert.doesNotMatch(text, /1\/1|不符|符合/);
		assert.ok(canRecheck(neutral));
		assert.match(
			header(neutral, () => {}),
			/重新核验/,
		);
		assert.doesNotMatch(header(neutral), /不符|符合/);
	});
});

describe("名单行下的一句话", () => {
	test("不符时说踩了哪一条；排除项踩中的写明是排除项", () => {
		assert.equal(
			excerptOf(
				person(
					of("must", "unfit", { reason: "只是挂名" }),
					of("boost", "fit", { quote: "带过团队", score: 90 }),
				),
			),
			"只是挂名",
		);
		assert.equal(
			excerptOf(
				person(
					of("must", "fit", { quote: "主导平台建设", score: 95 }),
					of("exclude", "fit", { quote: "临时代班三个月", score: 90 }),
				),
			),
			"排除项 · 临时代班三个月",
		);
	});

	test("必须项不符、又踩了排除项：先说踩中的排除项，它只有理由、必须项有摘录时也一样", () => {
		const vetoed = of("exclude", "fit", {
			reason: "一直是代班",
			score: 90,
		});
		for (const must of [
			of("must", "unfit", { reason: "只是挂名" }),
			of("must", "unfit", { reason: "只是挂名", quote: "名义负责人" }),
		])
			for (const claims of [
				[must, vetoed],
				[vetoed, must],
			])
				assert.equal(excerptOf(person(...claims)), "排除项 · 一直是代班");
		// 踩中了却什么都没留下，就退回说必须项差在哪里。
		assert.equal(
			excerptOf(
				person(
					of("must", "unfit", { reason: "只是挂名" }),
					of("exclude", "fit", { score: 90 }),
				),
			),
			"只是挂名",
		);
		// 排除项只是拿不准、人是因必须项不符的：说必须项。
		assert.equal(
			excerptOf(
				person(
					of("must", "unfit", { reason: "只是挂名" }),
					of("exclude", "borderline", { reason: "可能是代班" }),
				),
			),
			"只是挂名",
		);
	});

	test("留在名单上、但有排除项拿不准：先说它，没有摘录就说理由", () => {
		const must = of("must", "fit", { quote: "主导平台建设", score: 95 });
		assert.equal(
			excerptOf(
				person(must, of("exclude", "borderline", { reason: "可能是代班" })),
			),
			"排除项 · 可能是代班",
		);
		assert.equal(
			excerptOf(
				person(
					must,
					of("exclude", "borderline", {
						quote: "协助代班",
						reason: "可能是代班",
					}),
				),
			),
			"排除项 · 协助代班",
		);
		assert.equal(
			excerptOf(person(must, of("exclude", "unfit"))),
			"主导平台建设",
		);
	});
});
