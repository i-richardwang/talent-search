/** 供 tests/product-words.test.ts 与 eval:understand 校验的禁用内部术语（管理员页面除外）。 */
const INTERNAL_WORDS = [
	"库里",
	"词表",
	"条件表",
	"空表",
	"端点",
	"查询理解",
	"模型",
	"字段",
	"工具",
	"接着说",
	"这一轮",
	"读成",
	"查词",
	"核对",
	"敲",
] as const;

/** 业务用语白名单：校验前先剔除，避免「人才库里」等正常用语误命中「库里」。 */
const PRODUCT_WORDS = ["人才库"] as const;

export function internalWordsIn(text: string): string[] {
	const plain = PRODUCT_WORDS.reduce((t, word) => t.replaceAll(word, ""), text);
	return INTERNAL_WORDS.filter((word) => plain.includes(word));
}
