import "@tanstack/react-start/server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { DomainError } from "#/kernel/errors";
import {
	type DeploymentConfig,
	deploymentOf,
	type Edition,
	type ModuleId,
	type ModuleSet,
	moduleClosedMessage,
	resolveDeployment,
	validateModules,
} from "#/kernel/modules";

let processConfig: DeploymentConfig | undefined;

/** 模块装配是部署期不变量：按进程环境解析一次，非法配置每次读取都抛错而不是缓存。 */
function processDeployment(): DeploymentConfig {
	processConfig ??= resolveDeployment(process.env);
	return processConfig;
}

const scoped = new AsyncLocalStorage<DeploymentConfig>();

/** 在当前异步调用链内按指定装配运行，供测试和演示灌数覆盖进程形态。 */
export function withDeployment<T>(
	configOrEdition: DeploymentConfig | Edition,
	fn: () => T,
): T {
	const config =
		typeof configOrEdition === "string"
			? deploymentOf(configOrEdition)
			: configOrEdition;
	validateModules(config.modules);
	return scoped.run(config, fn);
}

export function deployment(): DeploymentConfig {
	return scoped.getStore() ?? processDeployment();
}

export function enabledModules(): ModuleSet {
	return deployment().modules;
}

export function moduleEnabled(id: ModuleId): boolean {
	return enabledModules()[id];
}

export function assertModuleEnabled(id: ModuleId): void {
	if (!moduleEnabled(id)) throw new DomainError(moduleClosedMessage(id));
}
