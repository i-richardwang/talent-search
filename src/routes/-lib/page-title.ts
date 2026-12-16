import type { DeploymentConfig } from "#/kernel/modules";

const PRODUCT_NAME = "人才搜索";

export function pageTitle(
	instanceName: string | null,
	...parts: string[]
): string {
	return [...parts, PRODUCT_NAME, instanceName].filter(Boolean).join(" · ");
}

type TitleContext = { match: { context: { deployment: DeploymentConfig } } };

/** 固定标题的页面直接用作 head；标题随数据变化的页面改用 pageTitle。 */
export function titled(...parts: string[]) {
	return ({ match }: TitleContext) => ({
		meta: [
			{ title: pageTitle(match.context.deployment.instanceName, ...parts) },
		],
	});
}
