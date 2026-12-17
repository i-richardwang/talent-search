import "@tanstack/react-start/server-only";
import { z } from "zod";

const READABLE = /[一-鿿]/;

/**
 * 领域服务的业务拒绝都是中文句子，可以原样交给调用方；数据库与运行时异常
 * 可能带出表名与语句，只记日志、对外换成通用说明。
 */
export function failureMessage(error: unknown): string {
	if (error instanceof z.ZodError)
		return `参数不正确：${error.issues.map((issue) => `${issue.path.join(".") || "输入"} ${issue.message}`).join("；")}`;
	if (error instanceof Response) return "没有权限执行这项操作";
	if (
		error instanceof Error &&
		READABLE.test(error.message) &&
		!("severity" in error)
	)
		return error.message;
	console.error("工作台操作失败", error);
	return "操作没有成功，请稍后重试";
}
