import { notFound } from "@tanstack/react-router";
import { z } from "zod";

/** 管理记录使用数据库分配的正整数编号。无效的地址走详情页的缺失态。 */
export function recordIdParam(value: string) {
	const id = z.int32().positive().safeParse(Number(value));
	if (!id.success) throw notFound();
	return id.data;
}
