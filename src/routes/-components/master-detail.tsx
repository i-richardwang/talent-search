import { Outlet, useChildMatches } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { WorkspaceSplit } from "#/components/ui/app-layout";

/** 列表页和它的详情子路由：地址进到子路由就打开详情，列表保持挂载。 */
export function MasterDetail({ children }: { children: ReactNode }) {
	const open = useChildMatches({ select: (matches) => matches.length > 0 });
	return (
		<WorkspaceSplit detail={open ? <Outlet /> : null}>
			{children}
		</WorkspaceSplit>
	);
}
