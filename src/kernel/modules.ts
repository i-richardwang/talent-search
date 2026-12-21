export const MODULE_IDS = ["sourcing", "pool", "copilot", "mcp"] as const;
export type ModuleId = (typeof MODULE_IDS)[number];
export type ModuleSet = Readonly<Record<ModuleId, boolean>>;

export const EDITIONS = ["search", "sourcing", "workbench"] as const;
export type Edition = (typeof EDITIONS)[number];
const DEFAULT_EDITION: Edition = "workbench";
const INSTANCE_NAME_MAX = 30;

type ModuleSpec = {
	label: string;
	/** 非空时至少启用其一。 */
	requiresAny: readonly ModuleId[];
};

export const MODULE_MANIFEST: Record<ModuleId, ModuleSpec> = {
	sourcing: { label: "寻访协作", requiresAny: [] },
	pool: { label: "外部人才库与跟进", requiresAny: [] },
	copilot: { label: "站内 AI 助手", requiresAny: ["sourcing", "pool"] },
	mcp: { label: "个人工作台 MCP", requiresAny: [] },
};

export const ALL_MODULES: ModuleSet = {
	sourcing: true,
	pool: true,
	copilot: true,
	mcp: true,
};

type EditionSpec = {
	label: string;
	modules: ModuleSet;
};

export const EDITION_MANIFEST: Record<Edition, EditionSpec> = {
	search: {
		label: "纯净寻才",
		modules: { sourcing: false, pool: false, copilot: false, mcp: false },
	},
	sourcing: {
		label: "内部寻访",
		modules: { sourcing: true, pool: false, copilot: false, mcp: false },
	},
	workbench: {
		label: "寻访工作台",
		modules: ALL_MODULES,
	},
};

export type DeploymentConfig = {
	/** 模块组合与某个预置形态完全一致时为该形态，否则为 custom。 */
	edition: Edition | "custom";
	modules: ModuleSet;
	instanceName: string | null;
};

export class ModuleConfigError extends Error {
	override name = "ModuleConfigError";
}

const isEdition = (value: string): value is Edition =>
	(EDITIONS as readonly string[]).includes(value);
const isModuleId = (value: string): value is ModuleId =>
	(MODULE_IDS as readonly string[]).includes(value);

export const moduleName = (id: ModuleId): string =>
	`${MODULE_MANIFEST[id].label}（${id}）`;

export const moduleClosedMessage = (id: ModuleId): string =>
	`当前版本没有开放「${MODULE_MANIFEST[id].label}」`;

export const editionLabel = (edition: Edition | "custom"): string =>
	edition === "custom" ? "自定义组合" : EDITION_MANIFEST[edition].label;

function moduleIdOf(token: string): ModuleId {
	if (isModuleId(token)) return token;
	throw new ModuleConfigError(
		`TALENT_MODULES 里的「${token}」不是可选模块，可选：${MODULE_IDS.join("、")}`,
	);
}

function editionOf(raw: string | undefined): {
	edition: Edition;
	explicit: boolean;
} {
	const value = raw?.trim();
	if (!value) return { edition: DEFAULT_EDITION, explicit: false };
	if (isEdition(value)) return { edition: value, explicit: true };
	throw new ModuleConfigError(
		`TALENT_EDITION=${value} 不是预置形态，可选：${EDITIONS.join("、")}`,
	);
}

function setOf(ids: Iterable<ModuleId>): ModuleSet {
	const on = new Set(ids);
	return {
		sourcing: on.has("sourcing"),
		pool: on.has("pool"),
		copilot: on.has("copilot"),
		mcp: on.has("mcp"),
	};
}

/** 增减语法（+mcp,-copilot）基于形态微调；显式清单（sourcing,copilot / none）直接列出启用的可选模块。 */
function modulesOf(
	base: { edition: Edition; explicit: boolean },
	raw: string | undefined,
): ModuleSet {
	if (!raw?.trim()) return EDITION_MANIFEST[base.edition].modules;
	const tokens = raw
		.split(",")
		.map((token) => token.trim())
		.filter(Boolean);
	if (tokens.length === 0)
		throw new ModuleConfigError(
			"TALENT_MODULES 没有写任何模块；只保留搜索内核请写 none，或设 TALENT_EDITION=search",
		);
	const deltas = tokens.filter((token) => /^[+-]/.test(token));
	if (deltas.length > 0 && deltas.length < tokens.length)
		throw new ModuleConfigError(
			"TALENT_MODULES 不能混用增减写法（+mcp、-copilot）和直接列出的模块，请只用其中一种",
		);
	if (deltas.length > 0) {
		const on = new Set(
			enabledModuleIds(EDITION_MANIFEST[base.edition].modules),
		);
		const touched = new Map<ModuleId, "+" | "-">();
		for (const token of deltas) {
			const id = moduleIdOf(token.slice(1));
			const sign = token[0] as "+" | "-";
			const earlier = touched.get(id);
			if (earlier !== undefined && earlier !== sign)
				throw new ModuleConfigError(
					`TALENT_MODULES 同时写了 +${id} 和 -${id}，请只保留一个`,
				);
			touched.set(id, sign);
			if (sign === "+") on.add(id);
			else on.delete(id);
		}
		return setOf(on);
	}
	if (base.explicit)
		throw new ModuleConfigError(
			`已设置 TALENT_EDITION=${base.edition}，TALENT_MODULES 只能用增减写法（如 +mcp、-copilot）；要直接列出模块，请删掉 TALENT_EDITION`,
		);
	if (tokens.length === 1 && tokens[0] === "none") return setOf([]);
	if (tokens.includes("none"))
		throw new ModuleConfigError(
			"TALENT_MODULES 的 none 表示只保留搜索内核，不能和其他模块写在一起",
		);
	return setOf(tokens.map(moduleIdOf));
}

export function validateModules(modules: ModuleSet): void {
	for (const id of enabledModuleIds(modules)) {
		const { requiresAny } = MODULE_MANIFEST[id];
		if (requiresAny.length > 0 && !requiresAny.some((dep) => modules[dep]))
			throw new ModuleConfigError(
				`${moduleName(id)}至少需要启用${requiresAny.map(moduleName).join("或")}之一；请一并启用 ${requiresAny.join(" 或 ")}，或去掉 ${id}`,
			);
	}
}

function instanceNameOf(raw: string | undefined): string | null {
	const name = raw?.trim();
	if (!name) return null;
	if ([...name].length > INSTANCE_NAME_MAX)
		throw new ModuleConfigError(
			`TALENT_INSTANCE_NAME 最多 ${INSTANCE_NAME_MAX} 个字，当前「${name}」超出`,
		);
	return name;
}

function editionMatching(modules: ModuleSet): Edition | "custom" {
	return (
		EDITIONS.find((edition) =>
			MODULE_IDS.every(
				(id) => EDITION_MANIFEST[edition].modules[id] === modules[id],
			),
		) ?? "custom"
	);
}

export function deploymentOf(
	source: Edition | ModuleSet,
	instanceName: string | null = null,
): DeploymentConfig {
	const modules =
		typeof source === "string" ? EDITION_MANIFEST[source].modules : source;
	return {
		edition: typeof source === "string" ? source : editionMatching(modules),
		modules,
		instanceName,
	};
}

export function resolveDeployment(
	env: Record<string, string | undefined>,
): DeploymentConfig {
	const modules = modulesOf(editionOf(env.TALENT_EDITION), env.TALENT_MODULES);
	validateModules(modules);
	return deploymentOf(modules, instanceNameOf(env.TALENT_INSTANCE_NAME));
}

export function moduleActive(
	module: ModuleId | undefined,
	modules: ModuleSet,
): boolean {
	return module === undefined || modules[module];
}

export function enabledModuleIds(modules: ModuleSet): ModuleId[] {
	return MODULE_IDS.filter((id) => modules[id]);
}

export function modulesCsv(modules: ModuleSet): string {
	return enabledModuleIds(modules).join(",");
}

export function cacheByModules<T>(
	build: (modules: ModuleSet) => T,
): (modules: ModuleSet) => T {
	const cache = new Map<string, T>();
	return (modules: ModuleSet) => {
		const key = modulesCsv(modules);
		const hit = cache.get(key);
		if (hit !== undefined) return hit;
		const built = build(modules);
		cache.set(key, built);
		return built;
	};
}

export function deploymentSummary(
	config: DeploymentConfig,
): readonly (readonly [label: string, value: string])[] {
	const list = (ids: readonly ModuleId[]) =>
		ids.length > 0 ? ids.map(moduleName).join("、") : "无";
	const edition =
		config.edition === "custom"
			? editionLabel("custom")
			: `${editionLabel(config.edition)}（${config.edition}）`;
	return [
		["形态", edition],
		...(config.instanceName ? ([["实例", config.instanceName]] as const) : []),
		["已启用", list(enabledModuleIds(config.modules))],
		["未启用", list(MODULE_IDS.filter((id) => !config.modules[id]))],
	];
}

type AssemblyCapability = {
	label: string;
	status: string;
	ready: boolean;
};

/** 任务页「系统装配」：只给管理员看形态与各项能力是否接通，不含地址或密钥。 */
export type Assembly = {
	edition: Edition | "custom";
	editionLabel: string;
	instanceName: string | null;
	modules: { id: ModuleId; label: string; enabled: boolean }[];
	queues: string[];
	capabilities: AssemblyCapability[];
};
