import "./dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { MotionGlobalConfig } from "motion/react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { PersonData } from "#/components/person-detail";
import { PersonRecord } from "#/components/person-drawer";
import { abilitiesOf } from "#/kernel/auth";
import { ALL_MODULES, deploymentOf } from "#/kernel/modules";
import { Routed } from "../scripts/design-system/preview/routed";
import {
	SAMPLE_EXTERNAL_PERSON,
	SAMPLE_OWNER,
	SAMPLE_PERSON_LISTS,
	SAMPLE_SOURCES,
	SAMPLE_TODAY,
} from "../scripts/design-system/preview/samples/person";

MotionGlobalConfig.skipAnimations = true;

let host: HTMLElement;
let root: Root;

beforeEach(() => {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	document.body.innerHTML = "";
});

const personData = (id: string, name: string): PersonData => ({
	person: { ...SAMPLE_EXTERNAL_PERSON, personId: id, name },
	owner: SAMPLE_OWNER,
	educations: [],
	interviews: [],
	timeline: [],
	sources: SAMPLE_SOURCES,
	touches: [],
	lists: SAMPLE_PERSON_LISTS,
});

const user = {
	id: "viewer",
	name: "演示管理员",
	username: "admin",
	admin: true,
	abilities: abilitiesOf({ role: "admin", poolAccess: "operate" }, ALL_MODULES),
	touchAssist: false,
	copilot: true,
	orgs: ["示例科技"],
};

describe("列表页人员抽屉", () => {
	const pressArrowDown = (target: EventTarget = window, repeat = false) => {
		const event = new KeyboardEvent("keydown", {
			key: "ArrowDown",
			bubbles: true,
			cancelable: true,
			repeat,
		});
		target.dispatchEvent(event);
	};

	test("普通按钮与链接聚焦时仍可按 ↓ 切人；repeat、弹层打开与方向键控件聚焦时不切人", async () => {
		let nextCalls = 0;
		const data = personData("P1", "候选甲");
		await act(async () => {
			root.render(
				<Routed
					deployment={deploymentOf(ALL_MODULES)}
					root={{ user }}
					url="/candidates/P1"
				>
					<PersonRecord
						close={() => {}}
						data={data}
						navigation={{ next: () => nextCalls++ }}
						today={SAMPLE_TODAY}
					/>
				</Routed>,
			);
		});

		await act(async () => {
			pressArrowDown(window, true);
		});
		assert.equal(nextCalls, 0, "repeat 应忽略");

		for (const role of ["dialog", "alertdialog", "listbox", "menu"]) {
			const overlay = document.createElement("div");
			overlay.setAttribute("role", role);
			document.body.append(overlay);
			await act(async () => {
				pressArrowDown(window);
			});
			overlay.remove();
			assert.equal(nextCalls, 0, `${role} 打开时不应切人`);
		}

		for (const attrs of [
			{ role: "radio" },
			{ role: "tab" },
			{ role: "combobox" },
			{ "aria-haspopup": "menu" },
		]) {
			const control = document.createElement("button");
			for (const [k, v] of Object.entries(attrs)) control.setAttribute(k, v);
			host.append(control);
			await act(async () => {
				control.focus();
				pressArrowDown(control);
			});
			control.remove();
			assert.equal(nextCalls, 0, "焦点在方向键控件上时不应切人");
		}

		const plainButton = document.createElement("button");
		host.append(plainButton);
		await act(async () => {
			plainButton.focus();
			pressArrowDown(plainButton);
		});
		plainButton.remove();
		assert.equal(nextCalls, 1, "普通按钮聚焦时应可继续按 ↓ 切人");

		const link = document.createElement("a");
		link.href = "/candidates/P1";
		host.append(link);
		await act(async () => {
			link.focus();
			pressArrowDown(link);
		});
		link.remove();
		assert.equal(nextCalls, 2, "人名链接聚焦时应可按 ↓ 切人");
	});

	test("切换 personId 时重置操作弹窗状态", async () => {
		const renderPerson = (id: string, name: string) =>
			act(async () => {
				root.render(
					<Routed
						deployment={deploymentOf(ALL_MODULES)}
						root={{ user }}
						url={`/candidates/${id}`}
					>
						<PersonRecord
							close={() => {}}
							data={personData(id, name)}
							today={SAMPLE_TODAY}
						/>
					</Routed>,
				);
			});
		await renderPerson("P1", "候选甲");
		const contactBtn = host.querySelector<HTMLButtonElement>(
			'button[aria-label="登记联系"], button[title="登记联系"]',
		);
		assert.ok(contactBtn);
		await act(async () => {
			contactBtn.click();
		});
		assert.match(document.body.textContent ?? "", /登记联系 · 候选甲/);

		await renderPerson("P2", "候选乙");
		assert.equal(
			document.body.querySelector('[role="dialog"]'),
			null,
			"切人后登记联系弹窗应关闭重置",
		);
	});
});
