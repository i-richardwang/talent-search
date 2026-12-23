/**
 * 业务规则的拒绝：message 是写给用户看的中文句子，可以原样交给页面、AI 助手与外部令牌。
 * 其余异常（数据库、运行时、配置）一律只记日志，对外换成通用说明。
 */
export class DomainError extends Error {
	override name = "DomainError";
	/** 被拒绝的操作对象，预检里用来指明是哪一项。 */
	readonly target?: string;

	constructor(message: string, options?: { target?: string; cause?: unknown }) {
		super(message, options?.cause === undefined ? undefined : options);
		this.target = options?.target;
	}
}

/**
 * 写进日志的异常：只留类型、错误码与调用位置。数据库和上游的报错文本会带出查询参数、
 * 需求原话与经历原文，一律不进日志。
 */
export function errorTrace(error: unknown): Record<string, unknown> {
	if (!(error instanceof Error)) return { thrown: typeof error };
	const { code, constraint } = error as {
		code?: unknown;
		constraint?: unknown;
	};
	return {
		name: error.name,
		...(code !== undefined && { code }),
		...(constraint !== undefined && { constraint }),
		at: (error.stack ?? "")
			.split("\n")
			.filter((line) => /^\s+at /.test(line))
			.map((line) => line.trim()),
		...(error.cause !== undefined && { cause: errorTrace(error.cause) }),
	};
}
