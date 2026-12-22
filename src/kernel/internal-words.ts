/** 无论在什么业务语境下都指系统内部处理的词。 */
const SYSTEM_WORDS = [
	"库里",
	"词表",
	"条件表",
	"空表",
	"端点",
	"查询理解",
	"字段",
	"接着说",
	"这一轮",
	"读成",
	"查词",
	"敲",
] as const;

/** 供 tests/product-words.test.ts 与 eval:understand 校验的禁用内部术语（管理员页面除外）。 */
const INTERNAL_WORDS = [...SYSTEM_WORDS, "模型", "工具", "核对"] as const;

/** 候选人的工作内容本来就这么叫：校验前先剔除，单说「模型」「工具」指的才是系统自己。 */
const BUSINESS_WORDS = [
	/人才库/g,
	/(?:大|语言|基础|多模态|视觉|语音|扩散|世界|三维|算法|推荐|排序|预测|数据|机器学习|深度学习|风控|信用|评分|反欺诈|定价|估值|财务|业务|能力|胜任力|素质)模型/g,
	/模型(?=训练|预训练|微调|推理|部署|压缩|量化|蒸馏|评测|优化|算法|工程|研发|开发)/g,
	/(?:AI|BI|办公|效率|研发|开发|测试|设计|运营|营销|销售|数据|分析|低代码|提效)\s*工具/gi,
	/工具(?=链|开发|研发|产品|软件|平台)/g,
	/(?:账目|账务|合同|单据|票据|库存)核对|核对(?=账|单据|票据|合同|库存)/g,
] as const;

/** 核验理由里说处理过程的词句：不误伤「数仓模型」「维度模型」「工具链」等业务说法。 */
const PROCESS_PHRASES = [
	/模型(?:判定|判断|认为|打分|推测|猜测|结论|核对|核验|提示|无法|未能|给出)/g,
	/(?:系统|算法|AI)(?:判定|判断|打分|核对|核验|提示)/gi,
	/工具(?:调用|参数|返回|核对)|调用工具/g,
	/(?:经|逐段|系统)?核对(?:后|结果|确认|符合|不符|经历|简历|无误)/g,
] as const;

export function internalWordsIn(text: string): string[] {
	const plain = BUSINESS_WORDS.reduce((t, word) => t.replace(word, "·"), text);
	return INTERNAL_WORDS.filter((word) => plain.includes(word));
}

export function processTermsIn(text: string): string[] {
	const plain = text.replace(/人才库/g, "·");
	const words: string[] = SYSTEM_WORDS.filter((word) => plain.includes(word));
	for (const pattern of PROCESS_PHRASES)
		for (const match of plain.matchAll(pattern)) words.push(match[0]);
	return words;
}
