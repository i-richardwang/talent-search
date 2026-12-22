import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
	cleanContactText,
	contactEmail,
	contactPhone,
	maskContactText,
} from "#/kernel/contact";
import { blindRedactor } from "#/kernel/redaction";
import { sanitized } from "#/kernel/resume";
import { contactKeys } from "#/platform/db/identity-keys";

const none = { phone: "", email: "", wechat: "" };
/** 入库清洗只做全半角规范化（NFKC），正文内容一字不少。 */
const PROSE = [
	"2020-2023 负责推荐系统",
	"2021-03-01 上线",
	"2019.07-2021.12 期间 DAU 10000000，订单 20210301123456 笔",
	"微信 Google 登录接入",
	"微信：H5 开发与小程序，粉丝 100 万",
	"AVX: SIMD 优化，Java 与 AI 平台",
	"电话：外呼客户回访；邮箱：系统改造；微信支付对账",
	"版本 3.10.2024，区间 100-200-3000，同比 +15 20 30",
	"提交 a3f13812345678bc9d 已合入，流水号 e13912345678，摘要 13812345678abcdef",
];

test("入库清洗不动日期、区间、指标与提到通信产品的正文", () => {
	for (const text of PROSE) {
		for (const wechat of ["", "go", "ai", "java"]) {
			assert.equal(
				cleanContactText(text, { ...none, wechat }),
				text.normalize("NFKC"),
			);
			assert.equal(maskContactText(text, { ...none, wechat }), text);
		}
	}
	const [job] = sanitized({
		name: "合成某甲",
		school: "",
		education: "",
		contacts: { phone: "", email: "", wechat: "go" },
		experiences: PROSE.map((description) => ({
			company: "合成 Google 生态",
			title: "Go 工程师 2020-2023",
			description,
			start: "2020",
			end: "2023",
		})),
	}).experiences;
	assert.equal(job?.company, "合成 Google 生态");
	assert.equal(job?.title, "Go 工程师 2020-2023");
	assert.equal(job?.description, PROSE[0]);
});

test("登记的手机、邮箱、微信按原值剥离，不连带词内片段", () => {
	const contacts = {
		phone: "+86 155-0000-0001",
		email: "Sample@Example.invalid",
		wechat: "sample_handle",
	};
	assert.equal(
		cleanContactText(
			"建设平台，电话 155 0000 0001 或 +8615500000001，sample@example.invalid，加 Sample_Handle 详谈；sample_handles 项目",
			contacts,
		),
		"建设平台,电话  或 ,,加  详谈;sample_handles 项目",
	);
	assert.equal(
		cleanContactText("编号 915500000001 与 1550000000199", contacts),
		"编号 915500000001 与 1550000000199",
	);
	assert.equal(
		cleanContactText("传真 4155550123 转 (415) 555-0123", {
			...none,
			phone: "+1 415 555 0123",
		}),
		"传真 4155550123 转",
	);
	assert.equal(
		cleanContactText("总机 5550", { ...none, phone: "5550" }),
		"总机 5550",
	);
	const short = { ...none, wechat: "abc" };
	assert.equal(cleanContactText("熟悉 abc 分析法", short), "熟悉 abc 分析法");
	assert.equal(cleanContactText("微信 abc，可联系", short), ",可联系");
	assert.equal(cleanContactText("微信号：abc", short), "");
});

test("未登记的联系方式只认形态明确的：带分隔符的字段、邮箱与真实电话", () => {
	for (const [text, cleaned] of [
		["手机号：13800000000，研发", ",研发"],
		["微信号：abc_123；负责对账", ";负责对账"],
		["邮箱：a@b.invalid", ""],
		["WeChat: hidden_handle", ""],
		["vx=handle_2024 研发", "研发"],
		["联系方式：见附件，研发", ",研发"],
		["微信号wxid_private123 研发", "研发"],
		["加 wxid_abc123def 沟通", "加  沟通"],
		["工程师 15500000001", "工程师"],
		["+1 (415) 555-0123 研发", "研发"],
		["座机 010-12345678 或 (021) 1234567", "座机  或"],
		["138 0000 0000 研发", "研发"],
		["Tel13800000000 研发", "Tel 研发"],
	] as const)
		assert.equal(cleanContactText(text), cleaned, text);
	assert.equal(
		maskContactText("电话 １３８００００００００ 邮箱 a＠b.invalid"),
		"电话 *** 邮箱 ***",
	);
});

test("身份键只收格式成立的手机与邮箱", () => {
	for (const placeholder of ["无", "暂无", "N/A", "保密", "123", "", "a@b"])
		assert.deepEqual(
			contactKeys({ phone: placeholder, email: placeholder }),
			[],
			placeholder,
		);
	assert.equal(contactPhone("123456"), null);
	assert.equal(contactPhone("1234567"), "1234567");
	assert.equal(contactPhone("1".repeat(16)), null);
	assert.equal(contactPhone("+86 138-0000-0000"), "13800000000");
	assert.equal(contactPhone("008613800000000"), "13800000000");
	assert.equal(
		contactEmail("  Sample@Example.Invalid "),
		"sample@example.invalid",
	);
	assert.equal(contactEmail("sample@example"), null);
	// 与校验前的算法一致：手机取规范化数字、邮箱取小写，各自 sha256。
	const sha = (value: string) =>
		createHash("sha256").update(value).digest("hex");
	assert.deepEqual(
		contactKeys({ phone: "+86 138-0000-0000", email: " A@B.Invalid " }),
		[
			{ kind: "phone", value: sha("13800000000") },
			{ kind: "email", value: sha("a@b.invalid") },
		],
	);
	assert.deepEqual(
		contactKeys({ phone: "暂无", email: "a@b.invalid" }).map((k) => k.kind),
		["email"],
	);
});

test("送给看不到人名的一方前，遮掉登记的姓名、工号、人员编号与联系方式", () => {
	const redact = blindRedactor({
		names: ["合成某甲", "Sample Jia"],
		empId: "1024",
		personId: "P-0001",
		contacts: [{ phone: "13800000000", wechat: "jia_handle" }, {}],
	});
	assert.equal(
		redact(
			"合成某甲（sample jia，工号 1024，P-0001）负责 10245 台设备，2020-2023 上线；13800000000 / jia_handle",
		),
		"***（***，工号 ***，***）负责 10245 台设备，2020-2023 上线；*** / ***",
	);
	assert.equal(
		blindRedactor({ names: ["甲"], personId: "" })("甲方交付 2021-03-01"),
		"甲方交付 2021-03-01",
	);
});

test("登记值与正文一边全角一边半角也遮得住；没有残留的正文保留原来的写法", () => {
	const redact = blindRedactor({
		names: ["Ｓａｍｐｌｅ Yi"],
		empId: "YQ567",
		personId: "P-0002",
	});
	assert.equal(
		redact("ＹＱ５６７ 与 Sample Yi 负责（Ａ 类）指标"),
		"*** 与 *** 负责(A 类)指标",
	);
	assert.equal(redact("ＹＱ５６７８ 是设备编号"), "ＹＱ５６７８ 是设备编号");
	assert.equal(redact("YQ567 负责（Ａ 类）指标"), "*** 负责（Ａ 类）指标");
});
