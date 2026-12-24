import {
	createStartHandler,
	defaultStreamHandler,
} from "@tanstack/react-start/server";
import { createServerEntry } from "@tanstack/react-start/server-entry";
import {
	logAssessment,
	observeAssessments,
} from "#/agents/search/assessment-metrics";
import { bootDeployment } from "#/capabilities/admin/assembly";
import { logModelCall, observeModelCalls } from "#/platform/ai/telemetry";
import { quietOnDisconnect } from "#/platform/http/disconnect";
import { registerShutdown } from "#/platform/runtime/shutdown";
import { startJobs } from "#/surfaces/jobs";

bootDeployment();
observeModelCalls(logModelCall);
observeAssessments(logAssessment);

// 异步启动调度器，数据库暂不可用时仅记录日志，不阻塞 HTTP 服务
void startJobs().catch((error) => console.error("后台任务没能启动：", error));
registerShutdown();

export default createServerEntry({
	fetch: quietOnDisconnect(createStartHandler(defaultStreamHandler)),
});
