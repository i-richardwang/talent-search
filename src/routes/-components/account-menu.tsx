import { KeyRoundIcon, LogOutIcon, PlugIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { AppNavIdentity } from "#/components/ui/app-layout";
import { Avatar } from "#/components/ui/avatar";
import {
	DropdownMenuHeader,
	DropdownMenuPopup,
	DropdownMenuPortal,
	DropdownMenuPositioner,
	DropdownMenuRoot,
	DropdownMenuTrigger,
	renderDropdownMenuItems,
} from "#/components/ui/dropdown-menu";
import { toast } from "#/components/ui/toast";
import { useViewerPermissions } from "#/components/viewer-permissions";
import { dots } from "#/kernel/format";
import { orgName } from "#/kernel/org";
import { changePassword } from "#/surfaces/rpc/auth-functions";
import { authClient } from "../-lib/auth-client";
import { useOpenedOnce } from "../-lib/use-opened-once";
import { clearCurrentUserCache } from "../-lib/viewer";
import { PasswordDialog } from "./password-dialog";

const LazyTokenDialog = lazy(() =>
	import("./token-dialog").then((m) => ({ default: m.TokenDialog })),
);

export function AccountMenu({
	user,
}: {
	user: { name: string; username: string; admin: boolean; orgs: string[] };
}) {
	const { abilities } = useViewerPermissions();
	const canIssue = abilities["token:manage"];
	const [changing, setChanging] = useState(false);
	const [tokens, setTokens] = useState(false);
	const tokensLoaded = useOpenedOnce(tokens);
	const signOut = async () => {
		try {
			const { error } = await authClient.signOut();
			if (error) throw error;
			clearCurrentUserCache();
			window.location.replace("/login");
		} catch {
			toast.error("退出登录没有成功，请重试");
		}
	};
	return (
		<>
			<DropdownMenuRoot>
				<DropdownMenuTrigger>
					<AppNavIdentity
						avatar={<Avatar seed={user.username} size={28} />}
						name={user.name}
					/>
				</DropdownMenuTrigger>
				<DropdownMenuPortal>
					<DropdownMenuPositioner>
						<DropdownMenuPopup className="min-w-75">
							<DropdownMenuHeader className="flex items-center gap-2.5">
								<Avatar seed={user.username} size={36} />
								<div className="min-w-0">
									<p className="truncate font-semibold">{user.name}</p>
									<p className="truncate text-fg-secondary text-xs">
										{dots(
											user.username === user.name ? null : user.username,
											user.admin ? "管理员" : null,
										)}
									</p>
									<p
										className="truncate text-fg-secondary text-xs"
										title={user.orgs.join("\n")}
									>
										{user.orgs.length > 0
											? `数据范围：${user.orgs.map(orgName).join("、")}`
											: "还没有数据范围，请联系管理员"}
									</p>
								</div>
							</DropdownMenuHeader>
							{renderDropdownMenuItems([
								{
									icon: KeyRoundIcon,
									key: "password",
									label: "修改密码",
									onClick: () => setChanging(true),
								},
								...(canIssue
									? [
											{
												icon: PlugIcon,
												key: "tokens",
												label: "访问令牌",
												onClick: () => setTokens(true),
											},
										]
									: []),
								{ type: "divider" },
								{
									icon: LogOutIcon,
									key: "sign-out",
									label: "退出登录",
									onClick: () => void signOut(),
								},
							])}
						</DropdownMenuPopup>
					</DropdownMenuPositioner>
				</DropdownMenuPortal>
			</DropdownMenuRoot>
			<PasswordDialog
				onChange={async (current, next) => {
					const refused = await changePassword({ data: { current, next } });
					if (!refused) clearCurrentUserCache();
					return refused;
				}}
				onClose={() => setChanging(false)}
				open={changing}
			/>
			{canIssue && tokensLoaded && (
				<Suspense fallback={null}>
					<LazyTokenDialog onClose={() => setTokens(false)} open={tokens} />
				</Suspense>
			)}
		</>
	);
}
