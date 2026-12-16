import { createContext, type ReactNode, use } from "react";
import { type DeploymentConfig, deploymentOf } from "#/kernel/modules";

/** 默认按完整工作台渲染，独立渲染组件（测试、设计系统预览）不必包一层。 */
const DeploymentContext = createContext<DeploymentConfig>(
	deploymentOf("workbench"),
);

export function DeploymentProvider({
	value,
	children,
}: {
	value: DeploymentConfig;
	children: ReactNode;
}) {
	return <DeploymentContext value={value}>{children}</DeploymentContext>;
}

export function useDeployment() {
	return use(DeploymentContext);
}
