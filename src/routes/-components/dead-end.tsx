import { Link, useRouter } from "@tanstack/react-router";
import {
	CloudAlertIcon,
	FileQuestionMarkIcon,
	type LucideIcon,
	RotateCwIcon,
	SearchXIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "#/components/ui/button";
import { Empty } from "#/components/ui/empty";
import { useSignedInCheck } from "../-lib/viewer";
import { PageHeader } from "./page-header";

function DeadEnd({
	icon,
	title,
	description,
	hint,
	retry,
}: {
	icon: LucideIcon;
	title: string;
	description: string;
	hint: string;
	retry?: ReactNode;
}) {
	return (
		<>
			<PageHeader title={null} />
			<main
				className="flex flex-1 flex-col items-center justify-center px-6 pb-11"
				id="main"
				tabIndex={-1}
			>
				<Empty
					action={
						<div className="flex gap-2">
							{retry}
							<Button
								render={<Link to="/" />}
								type={retry ? "default" : "primary"}
							>
								返回首页
							</Button>
						</div>
					}
					description={
						<>
							<p>{description}</p>
							<p>{hint}</p>
						</>
					}
					icon={icon}
					size="large"
					title={<h1>{title}</h1>}
				/>
			</main>
		</>
	);
}

export function PageNotFound() {
	return (
		<DeadEnd
			description="链接无效或页面已被移除。"
			hint="检查一下地址，或回到首页重新开始一次搜索。"
			icon={FileQuestionMarkIcon}
			title="页面不存在"
		/>
	);
}

export function TurnNotFound() {
	return (
		<DeadEnd
			description="链接可能已失效，或记录已被删除。"
			hint="最近搜索里还留着的记录可以直接打开，或回到首页重新搜一次。"
			icon={SearchXIcon}
			title="这条搜索记录不存在"
		/>
	);
}

export function PageError() {
	const router = useRouter();
	useSignedInCheck();
	return (
		<DeadEnd
			description="可能是网络或服务器的临时问题。"
			hint="重新加载一次试试；一直打不开请联系管理员。"
			icon={CloudAlertIcon}
			retry={
				<Button
					icon={RotateCwIcon}
					onClick={() => router.invalidate()}
					type="primary"
				>
					重新加载
				</Button>
			}
			title="这一页没能打开"
		/>
	);
}
