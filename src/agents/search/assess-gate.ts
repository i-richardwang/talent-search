import "@tanstack/react-start/server-only";
import { gate } from "#/kernel/concurrent";
import { verificationConcurrency } from "#/platform/ai/router";

/** 进程级经历核验请求并发上限，防止多用户并发查询打满模型端点；上限每次放行时现读配置。 */
export const assessGate = gate(() => verificationConcurrency().requests);
