import { notFound } from "@tanstack/react-router";
import type { DeploymentConfig, ModuleId } from "#/kernel/modules";

declare module "@tanstack/react-router" {
	interface StaticDataRouteOption {
		module?: ModuleId;
	}
}

export function assertRouteModule(
	context: { deployment: DeploymentConfig },
	module: ModuleId,
): void {
	if (!context.deployment.modules[module]) throw notFound();
}

export function moduleGuard(module: ModuleId) {
	return ({ context }: { context: { deployment: DeploymentConfig } }) => {
		assertRouteModule(context, module);
	};
}
