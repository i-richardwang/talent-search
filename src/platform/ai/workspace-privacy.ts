import "@tanstack/react-start/server-only";
import type { ModelMessage } from "ai";
import { type PiiRange, replacePii } from "#/kernel/pii-mention";
import { detectPii } from "./pii-guard";

export class PrivacyUnavailable extends Error {
	constructor() {
		super("本地隐私保护暂不可用，已停止整理，请稍后再试");
	}
}

/** 每次调用独享。相同的文本只识别一次，后续步骤仍按最新的登记值复核。 */
export class WorkspacePrivacy {
	private readonly cache = new Map<
		string,
		Awaited<ReturnType<typeof detectPii>>[number]
	>();

	constructor(
		private readonly signal?: AbortSignal,
		private readonly redact?: (s: string) => string,
	) {}

	async mask(
		texts: readonly string[],
		replace: (
			raw: string,
			person: boolean,
			range: PiiRange,
			index: number,
		) => string = () => "***",
		known?: RegExp,
	) {
		const normalized = texts.map((t) => t.normalize("NFKC"));
		const fresh = [
			...new Set(normalized.filter((t) => t && !this.cache.has(t))),
		];
		try {
			this.signal?.throwIfAborted();
			if (fresh.length) {
				const results = await detectPii(fresh, this.signal);
				for (const [i, t] of fresh.entries()) {
					const spans = results[i];
					if (!spans) throw new PrivacyUnavailable();
					this.cache.set(t, spans);
				}
			}
			return texts.map((t, i) => {
				const n = normalized[i] ?? "";
				const masked = replacePii(
					n,
					this.cache.get(n) ?? [],
					known,
					(raw, person, range) => replace(raw, person, range, i),
				);
				return n === masked ? t : masked;
			});
		} catch {
			this.signal?.throwIfAborted();
			throw new PrivacyUnavailable();
		}
	}

	/** 发送每一步之前复核完整消息，涵盖 SDK 自动拼回的工具调用和纠错内容。 */
	async replay(
		messages: ModelMessage[],
		redact: (text: string) => string = this.redact ?? ((text) => text),
	) {
		const texts = new Set<string>();
		function visit(value: unknown, apply: (s: string) => string): unknown {
			if (typeof value === "string") return apply(value);
			if (typeof value === "number") {
				const masked = apply(String(value));
				return masked === String(value) ? value : masked;
			}
			if (Array.isArray(value)) return value.map((v) => visit(v, apply));
			if (!value || typeof value !== "object") return value;
			return Object.fromEntries(
				Object.entries(value).map(([k, v]) => [apply(k), visit(v, apply)]),
			);
		}
		function assertOnlyOwnKeys(
			record: Record<string, unknown>,
			allowed: readonly string[],
		) {
			for (const key of Object.keys(record)) {
				if (!allowed.includes(key) && record[key] !== undefined)
					throw new PrivacyUnavailable();
			}
		}
		function visitToolOutput(
			output: unknown,
			apply: (s: string) => string,
		): unknown {
			if (!output || typeof output !== "object" || Array.isArray(output))
				throw new PrivacyUnavailable();
			const record = output as Record<string, unknown>;
			if (!Object.hasOwn(record, "type") || !Object.hasOwn(record, "value"))
				throw new PrivacyUnavailable();
			assertOnlyOwnKeys(record, ["type", "value"]);
			switch (record.type) {
				case "text":
				case "error-text":
					if (typeof record.value !== "string") throw new PrivacyUnavailable();
					return { type: record.type, value: apply(record.value) };
				case "json":
				case "error-json":
					return { type: record.type, value: visit(record.value, apply) };
				case "content": {
					if (!Array.isArray(record.value)) throw new PrivacyUnavailable();
					return {
						type: "content",
						value: record.value.map((item) => {
							if (!item || typeof item !== "object" || Array.isArray(item))
								throw new PrivacyUnavailable();
							const entry = item as Record<string, unknown>;
							if (
								!Object.hasOwn(entry, "type") ||
								!Object.hasOwn(entry, "text")
							)
								throw new PrivacyUnavailable();
							assertOnlyOwnKeys(entry, ["type", "text"]);
							if (entry.type === "text" && typeof entry.text === "string")
								return { type: "text", text: apply(entry.text) };
							throw new PrivacyUnavailable();
						}),
					};
				}
				default:
					throw new PrivacyUnavailable();
			}
		}
		const project = (apply: (s: string) => string) =>
			messages.map((m) => {
				if (typeof m.content === "string")
					return { ...m, content: apply(m.content) };
				return {
					...m,
					content: m.content.map((part) => {
						if (part.type === "tool-call")
							return { ...part, input: visit(part.input, apply) };
						if (part.type === "tool-result")
							return { ...part, output: visitToolOutput(part.output, apply) };
						if ("text" in part) return { ...part, text: apply(part.text) };
						throw new PrivacyUnavailable();
					}),
				};
			}) as ModelMessage[];
		project((s) => {
			texts.add(s);
			return s;
		});
		const keys = [...texts];
		const masked = await this.mask(keys.map(redact));
		const lookup = new Map(keys.map((s, i) => [s, masked[i] ?? "***"]));
		return project((s) => lookup.get(s) ?? "***");
	}
}
