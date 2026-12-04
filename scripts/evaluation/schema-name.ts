/** 临时 schema 名称包含创建进程 PID 与随机后缀，供 scripts/test.ts 识别并清理异常中断残留的 schema。 */

import { randomBytes } from "node:crypto";

const PREFIX = "talent_test_";
const NAMED = new RegExp(`^${PREFIX}(\\d+)_[0-9a-f]{8}(_catalog)?$`);

export function tempSchema(): string {
	return `${PREFIX}${process.pid}_${randomBytes(4).toString("hex")}`;
}

export function catalogOf(schema: string): string {
	return `${schema}_catalog`;
}

export function ownerOf(schema: string): number | null {
	const pid = NAMED.exec(schema)?.[1];
	return pid === undefined ? null : Number(pid);
}
