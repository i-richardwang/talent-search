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
