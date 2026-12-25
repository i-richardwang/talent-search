import "@tanstack/react-start/server-only";
import { contactRanges } from "#/kernel/contact";
import { DomainError } from "#/kernel/errors";
import {
	containsIdentifier,
	employeeNumber,
	originalRange,
	type PiiRange,
} from "#/kernel/pii-mention";
import { exactValue } from "#/kernel/redaction";
import { WorkspacePrivacy } from "#/platform/ai/workspace-privacy";
import type { Redact } from "#/platform/db/blind-redactors";

type Mention = { raw: string; employee?: string; source?: PiiRange };

const WORD = /\[\[M[1-9]\d*\]\]/g;
const placeholder = /\[\[[^\]\n]{0,60}\]\]/g;
export const HIDDEN = "（已隐藏）";
export const neutral = (s: string) => s.replace(placeholder, HIDDEN);
const unsafe = () =>
	new DomainError("请省略姓名和私人信息，公司或岗位等业务词可保留原话引用");

function pattern(values: Set<string>) {
	return values.size
		? new RegExp(
				[...values]
					.sort((a, b) => b.length - a.length)
					.map(exactValue)
					.join("|"),
				"gi",
			)
		: undefined;
}

/** 只为用户说过的词签发可在本地使用的引用。资料、模型回复和联系方式不能签发。 */
export class UserWords {
	readonly privacy: WorkspacePrivacy;
	readonly mentions = new Map<string, Mention>();
	private readonly registered = new Set<string>();
	private readonly identifiers = new Set<string>();
	private readonly words = new Map<string, string | undefined>();
	private identities?: RegExp;
	private known?: RegExp;
	private privateCount = 0;

	constructor(
		private readonly redactProfiles: Redact,
		signal?: AbortSignal,
	) {
		this.privacy = new WorkspacePrivacy(signal, this.redact);
	}

	register(name: string, ...ids: string[]) {
		const size = this.registered.size;
		for (const value of [name, ...ids]) {
			const v = value.normalize("NFKC").trim();
			if (v.length >= 2) this.registered.add(v);
		}
		for (const id of ids)
			this.identifiers.add(id.normalize("NFKC").trim().toLowerCase());
		if (size !== this.registered.size) {
			this.known = undefined;
			this.identities = undefined;
		}
	}

	protect(values: string[]) {
		for (const value of values) {
			const v = value.normalize("NFKC").trim();
			if (v && !this.words.has(v)) this.words.set(v, undefined);
		}
		this.known = undefined;
	}

	names() {
		this.known ??= pattern(new Set([...this.registered, ...this.words.keys()]));
		return this.known;
	}

	// 真实编号可能恰好是 P1，复核正文时保留已插入的引用。
	redact = (text: string) => {
		const names = this.names();
		return text
			.split(/(\[\[[PMUC][1-9]\d*\]\])/g)
			.map((part, i) => {
				if (!part || i % 2 === 1) return part;
				const safe = this.redactProfiles(part);
				return names ? safe.replace(names, "***") : safe;
			})
			.join("");
	};

	private mention(raw: string, person: boolean, source?: PiiRange) {
		const employee = employeeNumber(raw);
		if (employee && !contactRanges(raw).length) this.register("", employee);
		else if (!person || this.identifiers.has(raw.toLowerCase()))
			return `[[C${++this.privateCount}]]`;
		const token = `[[M${this.mentions.size + 1}]]`;
		this.mentions.set(token, { raw, employee, source });
		if (!employee) this.words.set(raw, token);
		this.known = undefined;
		return token;
	}

	async encode(pieces: string[], userPiece: (index: number) => boolean) {
		const source = originalRange(pieces.at(-1) ?? "");
		return this.privacy.mask(
			pieces.map((text) =>
				text
					.normalize("NFKC")
					.replace(placeholder, (m) => "□".repeat(m.length)),
			),
			(raw, person, range, i) =>
				userPiece(i)
					? this.mention(
							raw,
							person,
							i === pieces.length - 1 ? source(range) : undefined,
						)
					: "***",
			this.names(),
		);
	}

	private registeredText(text: string) {
		this.identities ??= pattern(this.registered);
		const normalized = text.normalize("NFKC");
		return (
			(this.identities && normalized.search(this.identities) >= 0) ||
			this.redactProfiles(normalized) !== normalized ||
			containsIdentifier(normalized) ||
			contactRanges(normalized).length > 0
		);
	}

	/** 工具返回中出现用户刚说过的业务词时，仍用同一引用。 */
	reference = (raw: string, person: boolean) => {
		const ref = person && this.words.get(raw);
		return ref && !this.registeredText(raw) ? ref : "***";
	};

	bindings(text: string) {
		const bindings = new Map<string, string>();
		const rest = text.replace(WORD, (token) => {
			const mention = this.mentions.get(token);
			if (
				!mention ||
				mention.employee ||
				this.identifiers.has(mention.raw.toLowerCase())
			)
				throw new DomainError(
					"请使用原话中的公司、岗位或经历，工号只能用于查人",
				);
			bindings.set(token, mention.raw);
			return "";
		});
		if (/\[\[|\]\]|\*\*\*/.test(rest.normalize("NFKC"))) throw unsafe();
		return bindings;
	}

	restore(text: string) {
		const bindings = this.bindings(text);
		return text.replace(WORD, (token) => bindings.get(token) ?? "");
	}

	note(template: string) {
		const text = this.restore(template);
		if (text.includes(HIDDEN) || this.registeredText(text)) throw unsafe();
		return text;
	}

	/** 对模型填写的文字复核，原话只在应用内替换，不参与重答。 */
	async verify(templates: string[]) {
		const safe = await this.privacy.mask(templates.map(this.redact));
		if (safe.some((s, i) => s !== templates[i])) throw unsafe();
	}
}
