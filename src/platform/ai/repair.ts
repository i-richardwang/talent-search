import "@tanstack/react-start/server-only";
import {
	type FinishReason,
	InvalidToolInputError,
	type ToolCallRepairFunction,
	ToolChoiceViolationError,
	type ToolSet,
} from "ai";

/** 修复部分模型在工具参数 JSON 末尾多输出闭合括号的缺陷，截取首个完整对象后再走 schema 校验。 */
export const trailingBrackets: ToolCallRepairFunction<ToolSet> = async ({
	toolCall,
	error,
}) => {
	if (!InvalidToolInputError.isInstance(error)) return null;
	const object = leadingObject(toolCall.input);
	return object === null ? null : { ...toolCall, input: object };
};

export function leadingObject(text: string): string | null {
	const start = text.search(/\S/);
	if (text[start] !== "{") return null;
	let depth = 0;
	let quoted = false;
	let escaped = false;
	for (let i = start; i < text.length; i++) {
		const ch = text[i];
		if (quoted) {
			if (escaped) escaped = false;
			else if (ch === "\\") escaped = true;
			else if (ch === '"') quoted = false;
		} else if (ch === '"') quoted = true;
		else if (ch === "{" || ch === "[") depth++;
		else if ((ch === "}" || ch === "]") && --depth === 0)
			return /^[\s}\]]*$/.test(text.slice(i + 1))
				? text.slice(start, i + 1)
				: null;
	}
	return null;
}

/**
 * 要求调用工具的一步只回了正文时 SDK 抛 ToolChoiceViolationError；此前步骤已落下的工具结果仍然有效，
 * 交由调用方按自己的终态判断是否完成。
 */
export function violation(
	error: unknown,
): { finishReason: FinishReason; text: string } | null {
	if (!ToolChoiceViolationError.isInstance(error)) return null;
	const text = error.content
		.flatMap((part) => (part.type === "text" ? [part.text] : []))
		.join("");
	return { finishReason: error.finishReason, text };
}
