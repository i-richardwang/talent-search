import "@tanstack/react-start/server-only";
import { z } from "zod";
import { DomainError } from "#/kernel/errors";

export const GENERIC_FAILURE = "操作没有成功，请稍后重试";

/**
 * 只有业务拒绝（DomainError）与参数校验的说明可以原样交给调用方；数据库与运行时异常
 * 可能带出表名与语句，只记日志、对外换成通用说明。
 */
export function failureMessage(error: unknown): string {
	if (error instanceof z.ZodError)
		return `参数不正确：${error.issues.map((issue) => `${issue.path.join(".") || "输入"} ${issue.message}`).join("；")}`;
	if (error instanceof DomainError) return error.message;
	if (error instanceof Response) return "没有权限执行这项操作";
	console.error("工作台操作失败", error);
	return GENERIC_FAILURE;
}

/** 交给调用方之前把异常换成可以公开的那一种：业务拒绝与参数错误原样，其余只留通用说明。 */
export function publicError(error: unknown): Error {
	if (error instanceof DomainError || error instanceof z.ZodError) return error;
	return new DomainError(failureMessage(error));
}
