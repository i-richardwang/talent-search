import "@tanstack/react-start/server-only";
import { referencedPeople } from "#/capabilities/executor";
import { protectedSearchTerms } from "#/capabilities/search/turn-store";
import { visiblePeople } from "#/capabilities/workspace/references";
import { DomainError } from "#/kernel/errors";
import { KEYWORD_FIELDS } from "#/kernel/search/keywords";
import type {
	CopilotMessage,
	CopilotPageContext,
	CopilotRef,
} from "#/kernel/workspace-ops";
import { PrivacyUnavailable } from "#/platform/ai/workspace-privacy";
import type { Actor } from "#/platform/auth/access";
import { blindRedactors, type Redact } from "#/platform/db/blind-redactors";

import { HIDDEN, neutral, UserWords } from "./user-words";

type Row = Record<string, unknown>;
type Person = {
	id: string;
	name: string;
	role: string;
	token: string;
	redact: Redact;
};
type Colleague = {
	id: string;
	name: string;
	token: string;
	assignable: boolean;
};
const localKeywords = new Set<string>(KEYWORD_FIELDS);
const TOKEN = /\[\[([PMUC])([1-9]\d*)\]\]/g;
const INVALID = "无法确认这位人员，请先查找，再使用查到的人员引用";

const record = (v: unknown): v is Row =>
	!!v && typeof v === "object" && !Array.isArray(v);
const byToken = <T extends { token: string }>(
	values: Map<string, T>,
	s: string,
) => {
	const match = Array.from(values.values()).find((p) => p.token === s);
	if (!match) throw new DomainError(INVALID);
	return match;
};

/** 引用只在这次推理内有效。M 是原话中的一次提及，P 和 U 只能由已授权的资料签发。 */
export class TurnCodec {
	private readonly words: UserWords;
	private readonly people = new Map<string, Person>();
	private readonly colleagues = new Map<string, Colleague>();
	private readonly matches = new Map<
		string,
		{ ids: string[]; truncated: boolean }
	>();
	private readonly touches = new Set<number>();

	constructor(
		private readonly actor: Actor,
		signal?: AbortSignal,
	) {
		this.words = new UserWords((text) => {
			for (const p of this.people.values()) text = p.redact(text);
			return text;
		}, signal);
		this.words.register(actor.name, actor.id, actor.username);
	}

	get privacy() {
		return this.words.privacy;
	}

	private async protectSearches(turns: string[]) {
		if (!turns.length) return;
		this.words.protect(await protectedSearchTerms(this.actor.id, turns));
	}

	private async issue(ids: Set<string>) {
		const needed = [...ids].filter((id) => !this.people.has(id));
		if (!needed.length) return;
		const people = await visiblePeople(this.actor, needed);
		const redactors = await blindRedactors([...people.keys()]);
		for (const id of needed) {
			const row = people.get(id);
			if (!row || this.people.has(id)) continue;
			const redact = redactors.get(id);
			if (!redact) throw new PrivacyUnavailable();
			this.words.register(row.name, id);
			this.people.set(id, {
				...row,
				id,
				token: `[[P${this.people.size + 1}]]`,
				redact,
			});
		}
	}

	sourceRange(ref: string) {
		return this.words.mentions.get(ref)?.source;
	}

	recordCandidates(args: Row, body: Row) {
		const { q } = args;
		if (
			typeof q !== "string" ||
			!this.sourceRange(q) ||
			!Array.isArray(body.people)
		)
			return;
		const ids = body.people.flatMap((row) =>
			record(row) && typeof row.personId === "string" ? [row.personId] : [],
		);
		this.matches.set(q, { ids, truncated: body.hasMore === true });
	}

	candidatesFor(ref?: string) {
		const match = ref ? this.matches.get(ref) : undefined;
		const candidates = (match?.ids ?? []).flatMap((personId) => {
			const p = this.people.get(personId);
			return p ? [{ personId, name: p.name, role: p.role.slice(0, 200) }] : [];
		});
		return { candidates, ...(match?.truncated && { truncated: true }) };
	}

	// 只有同一账号才共用引用。被列为可转交的同事之后，该引用才能用来转交。
	private colleague(id: unknown, name: string, assignable = false) {
		this.words.register(name, typeof id === "string" ? id : "");
		if (typeof id !== "string" || !id) return "同事";
		const old = this.colleagues.get(id);
		const token = old?.token ?? `[[U${this.colleagues.size + 1}]]`;
		this.colleagues.set(id, {
			id,
			name,
			token,
			assignable: assignable || !!old?.assignable,
		});
		return token;
	}

	private person(id: string) {
		return this.people.get(id)?.token ?? "不可见人员";
	}

	async conversation(messages: CopilotMessage[], context: CopilotPageContext) {
		await this.issue(referencedPeople([context, messages]));
		await this.protectSearches([
			...(context.turnId ? [context.turnId] : []),
			...messages.flatMap((m) => (m.searches ?? []).map((s) => s.turnId)),
		]);
		const selected = context.selectedPeople?.flatMap(({ personId }) => {
			const p = this.people.get(personId);
			return p ? [{ personId: p.token, name: p.token }] : [];
		});
		const current = context.personId && this.people.get(context.personId);
		const {
			personName: _,
			personId: __,
			selectedPeople: ___,
			...page
		} = context;
		const pieces: string[] = [];
		const rows = messages.map(({ refs, role, text, ...rest }) => {
			const parts: (string | number)[] = [];
			let cursor = 0;
			if (role === "assistant")
				for (const ref of refs ?? []) {
					if (
						ref.start < cursor ||
						ref.start >= ref.end ||
						ref.end > text.length
					)
						throw new PrivacyUnavailable();
					parts.push(
						pieces.push(text.slice(cursor, ref.start)) - 1,
						this.person(ref.personId),
					);
					cursor = ref.end;
				}
			parts.push(pieces.push(text.slice(cursor)) - 1);
			return { role, parts, rest };
		});
		const userPieces = new Set(
			rows.flatMap((row) => (row.role === "user" ? row.parts : [])),
		);
		const clean = await this.words.encode(pieces, (i) => userPieces.has(i));
		const { history, safePage } = await this.project({
			history: rows.map((r) => r.rest),
			safePage: page,
		});
		const safeMessages = rows.map(({ role, parts }, i) => ({
			role,
			...history[i],
			text: parts
				.map((part) =>
					typeof part === "number"
						? this.words.redact(clean[part] ?? "")
						: part,
				)
				.join(""),
		}));
		const employeeNumbers = [...this.words.mentions].flatMap(([ref, item]) =>
			item.employee ? [ref] : [],
		);
		const sameSpelling = [
			...Map.groupBy(this.words.mentions, ([, item]) => item.raw).values(),
		]
			.filter((group) => group.length > 1)
			.map((group) => group.map(([ref]) => ref));
		return {
			messages: safeMessages,
			context: {
				...safePage,
				...(current
					? { personId: current.token, personName: current.token }
					: {}),
				...(selected?.length ? { selectedPeople: selected } : {}),
				...(sameSpelling.length ? { sameSpelling } : {}),
				...(employeeNumbers.length ? { employeeNumbers } : {}),
			},
		};
	}

	searchBindings(query: string): ReadonlyMap<string, string> {
		return this.words.bindings(query);
	}

	async decode(tool: string, args: Row) {
		if (tool === "ask_search" && typeof args.query === "string") {
			this.searchBindings(args.query);
			await this.words.verify([args.query]);
			return args;
		}
		const pending: string[] = [];
		const decode = (value: unknown, key: string): unknown => {
			if (Array.isArray(value)) return value.map((v) => decode(v, key));
			if (record(value)) {
				return Object.fromEntries(
					Object.entries(value).map(([k, v]) => [k, decode(v, k)]),
				);
			}
			if (
				key === "touchId" &&
				typeof value === "number" &&
				!this.touches.has(value)
			)
				throw new DomainError("请先查看要修改的联系记录");
			if (typeof value !== "string") return value;
			if (key === "personId" || key === "people")
				return byToken(this.people, value).id;
			if (
				key === "toUserId" ||
				key === "userId" ||
				(key === "owner" && !["mine", "unassigned"].includes(value))
			) {
				const colleague = byToken(this.colleagues, value);
				if (key !== "owner" && !colleague.assignable)
					throw new DomainError("请先在可转交的同事中选择");
				return colleague.id;
			}
			if (key === "q" && tool === "find_people") {
				const mention = this.words.mentions.get(value);
				if (mention) return mention.raw;
			}
			if (
				(tool === "search_talent" && localKeywords.has(key)) ||
				(tool === "find_people" && (key === "company" || key === "role"))
			)
				return this.words.restore(value);
			if (
				tool === "propose_operations" &&
				key === "ref" &&
				this.sourceRange(value)
			)
				return value;
			if (tool === "propose_operations") {
				if (["brief", "note", "notes", "appendNotes"].includes(key)) {
					pending.push(value);
					return this.words.note(value);
				}
				if (["name", "reason", "orgPath"].includes(key)) pending.push(value);
			}
			if (value.normalize("NFKC").includes("[[") || value.includes("***"))
				throw new DomainError("请省略敏感信息，姓名引用只放在人员参数里");
			return value;
		};
		const local = decode(args, "") as Row;
		if (pending.length) await this.words.verify(pending);
		return local;
	}

	async output(tool: string, body: Row) {
		if (tool === "list_assignees" && Array.isArray(body.people)) {
			const people = body.people.flatMap((row) => {
				if (
					!record(row) ||
					typeof row.id !== "string" ||
					typeof row.name !== "string"
				)
					return [];
				const { id, name } = row;
				const token = this.colleague(id, name, true);
				const mentions = [...this.words.mentions]
					.filter(([, { raw }]) => raw === name)
					.map(([ref]) => ref);
				return [{ userId: token, name: token, mentions }];
			});
			return { people };
		}
		await this.issue(referencedPeople(body));
		const searches = Array.isArray(body.searches) ? body.searches : [body];
		await this.protectSearches(
			searches.flatMap((search) =>
				record(search) && typeof search.turnId === "string"
					? [search.turnId]
					: [],
			),
		);
		return this.project(body);
	}

	private async project<T>(input: T): Promise<T> {
		const texts: string[] = [];
		const walk = (
			v: unknown,
			key: string,
			person: Person | undefined,
			mask: (s: string) => string,
		): unknown => {
			if (Array.isArray(v)) return v.map((x) => walk(x, key, person, mask));
			if (record(v)) {
				if (typeof v.personId === "string") {
					person = this.people.get(v.personId);
					if (!person) return { unavailable: true };
				}
				if (record(v.person) && typeof v.person.personId === "string") {
					person = this.people.get(v.person.personId);
					if (!person) return { unavailable: true };
				}
				if (typeof v.touchId === "number") this.touches.add(v.touchId);
				const pairs = [];
				for (const [field, value] of Object.entries(v)) {
					if (
						[
							"empId",
							"ownerId",
							"authorId",
							"experienceId",
							"contacts",
							"username",
							"email",
							"phone",
							"wechat",
						].includes(field)
					)
						continue;
					if (field === "id" && key === "owner") continue;
					if (
						field === "personId" ||
						(field === "name" && typeof v.personId === "string")
					) {
						pairs.push([field, person?.token]);
						continue;
					}
					if (
						field === "ownerName" ||
						field === "author" ||
						(field === "name" && key === "owner")
					) {
						pairs.push([
							field,
							typeof value === "string" && value
								? this.colleague(
										field === "author"
											? v.authorId
											: field === "ownerName"
												? v.ownerId
												: v.id,
										value,
									)
								: null,
						]);
						continue;
					}
					pairs.push([field, walk(value, field, person, mask)]);
				}
				return Object.fromEntries(pairs);
			}
			if (typeof v !== "string") return v;
			if (key === "people") return this.person(v);
			if (key === "toUserId" || key === "userId")
				return this.colleagues.get(v)?.token ?? "同事";

			if (
				(key === "turnId" || key === "listId" || key === "url") &&
				/^(?:\/s\/)?[a-f\d-]{36}$/i.test(v)
			)
				return v;
			return mask(neutral((person ? person.redact(v) : v).normalize("NFKC")));
		};
		walk(input, "", undefined, (s) => {
			texts.push(s);
			return s;
		});
		const safe = await this.privacy.mask(
			texts,
			this.words.reference,
			this.words.names(),
		);
		const byValue = new Map(texts.map((t, i) => [t, safe[i]]));
		return walk(input, "", undefined, (t) => byValue.get(t) ?? "***") as T;
	}

	render(raw: string) {
		const refs: CopilotRef[] = [];
		let text = "";
		let cursor = 0;
		for (const m of raw.matchAll(TOKEN)) {
			text += neutral(raw.slice(cursor, m.index)).replaceAll("***", HIDDEN);
			const token = m[0];
			const p = [...this.people.values()].find((v) => v.token === token);
			const u = [...this.colleagues.values()].find((v) => v.token === token);
			if (p) {
				refs.push({
					start: text.length,
					end: text.length + p.name.length,
					personId: p.id,
				});
				text += p.name;
			} else {
				const mention = this.words.mentions.get(token);
				text +=
					u?.name ?? (mention && !mention.employee ? mention.raw : HIDDEN);
			}
			cursor = m.index + token.length;
		}
		text += neutral(raw.slice(cursor))
			.replaceAll("***", HIDDEN)
			.replace(/\[\[[^\]]*$/, "");
		return { text, ...(refs.length ? { refs } : {}) };
	}
}
