import { useNavigate } from "@tanstack/react-router";
import {
	EllipsisIcon,
	KeyRoundIcon,
	NetworkIcon,
	PlusIcon,
	SearchXIcon,
	ShieldMinusIcon,
	ShieldPlusIcon,
	UserCheckIcon,
	UserXIcon,
} from "lucide-react";
import { useState } from "react";
import type { AccountRow } from "#/capabilities/admin/accounts";
import { useDeployment } from "#/components/deployment-context";
import { ActionIcon } from "#/components/ui/action-icon";
import { Button } from "#/components/ui/button";
import {
	DropdownMenuPopup,
	DropdownMenuPortal,
	DropdownMenuPositioner,
	DropdownMenuRoot,
	DropdownMenuTrigger,
	renderDropdownMenuItems,
} from "#/components/ui/dropdown-menu";
import { Empty } from "#/components/ui/empty";
import { confirmModal } from "#/components/ui/modal";
import { SearchBar } from "#/components/ui/search-bar";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { Tag } from "#/components/ui/tag";
import { toast } from "#/components/ui/toast";
import { POOL_ACCESS_LABEL, type PoolAccess } from "#/kernel/auth";
import { type OrgNode, orgName } from "#/kernel/org";
import type { TablePage } from "#/kernel/paging";
import {
	AdminPage,
	ListSurface,
	listSearch,
	useSearchDraft,
} from "../../-components/admin-page";
import { TablePageLink, TablePager } from "../../-components/table-pager";
import { accountLabel } from "../../-lib/account-label";
import { type AccountDialog, AccountModal } from "./account-dialogs";

/** `create` 返回初始密码，用户名已被占用时返回 null；`reset` 返回重置后的新密码。 */
export type AccountActions = {
	create: (
		username: string,
		name: string,
		admin: boolean,
		orgs: string[],
		poolAccess: PoolAccess,
	) => Promise<string | null>;
	reset: (username: string) => Promise<string>;
	setPermissions: (
		username: string,
		orgs: string[],
		poolAccess: PoolAccess,
	) => Promise<void>;
	orgs: () => Promise<OrgNode[]>;
	setAdmin: (username: string, admin: boolean) => Promise<void>;
	setDisabled: (username: string, disabled: boolean) => Promise<void>;
};

export function AccountsPage({
	list,
	q,
	targetQuery = q,
	self,
	actions,
	pending = false,
}: {
	list: TablePage<AccountRow>;
	q: string;
	targetQuery?: string;
	self: string;
	actions: AccountActions;
	pending?: boolean;
}) {
	const navigate = useNavigate({ from: "/accounts" });
	const [needle, setNeedle] = useSearchDraft(targetQuery);
	const empty = list.rows.length === 0;
	const search = (needle: string) =>
		void navigate({ search: listSearch(1, needle) });
	const [dialog, setDialog] = useState<AccountDialog | null>(null);
	const { pool } = useDeployment().modules;

	const reset = (account: AccountRow) =>
		confirmModal({
			content:
				"重置后对方所有设备上的登录都会退出，原来的密码不能再用。系统会生成一个新密码，只显示一次。",
			okText: "重置",
			onOk: async () => {
				try {
					const password = await actions.reset(account.username);
					setDialog({
						issued: { kind: "reset", password, username: account.username },
						step: "issued",
					});
				} catch (error) {
					toast.error("密码没有重置成功，请稍后重试");
					throw error;
				}
			},
			title: `重置「${account.username}」的密码？`,
		});

	const disable = (account: AccountRow) =>
		confirmModal({
			content:
				"停用后对方所有设备上的登录都会退出，之后不能再登录。搜索记录和操作记录都保留，需要时可以随时恢复。",
			okText: "停用",
			onOk: async () => {
				try {
					await actions.setDisabled(account.username, true);
					toast.success(`账号「${account.username}」已停用`);
				} catch (error) {
					toast.error("账号没有停用成功，请稍后重试");
					throw error;
				}
			},
			title: `停用「${account.username}」？`,
		});

	const enable = async (account: AccountRow) => {
		try {
			await actions.setDisabled(account.username, false);
		} catch {
			toast.error("账号没有恢复成功，请稍后重试");
		}
	};

	const grant = (account: AccountRow) =>
		confirmModal({
			content:
				"管理员能看任务和审计，能管理除自己以外的全部账号，包括别的管理员。之后可以随时取消。",
			okText: "设为管理员",
			onOk: async () => {
				try {
					await actions.setAdmin(account.username, true);
				} catch (error) {
					toast.error("没有设成管理员，请稍后重试");
					throw error;
				}
			},
			title: `把「${account.username}」设为管理员？`,
		});

	const revoke = async (account: AccountRow) => {
		try {
			await actions.setAdmin(account.username, false);
		} catch {
			toast.error("没有取消管理员，请稍后重试");
		}
	};

	return (
		<AdminPage
			right={
				<ActionIcon
					icon={PlusIcon}
					onClick={() => setDialog({ step: "create" })}
					size="header"
					title="新建账号"
				/>
			}
			title="账号"
		>
			<SearchBar
				aria-label="搜索用户名或显示名称"
				className="max-w-60"
				loading={pending}
				onChange={setNeedle}
				onSearch={search}
				placeholder="搜索用户名或显示名称"
				value={needle}
			/>
			<ListSurface busy={pending}>
				{empty ? (
					// 当前查看页面的管理员账号必然存在，因此列表为空仅可能由搜索无匹配导致。
					<Empty
						action={
							<Button disabled={pending} onClick={() => search("")}>
								清除搜索
							</Button>
						}
						icon={SearchXIcon}
						size="large"
						title="没有匹配的账号"
					/>
				) : (
					<Table
						inert={pending}
						footer={
							list.pages > 1 && (
								<TablePager
									linkTo={(page, state) => (
										<TablePageLink
											{...state}
											search={listSearch(page, q)}
											to="/accounts"
										/>
									)}
									pending={pending}
									table={list}
									units={{ row: "个", total: "个" }}
								/>
							)
						}
						narrow="stack"
					>
						<TableHeader>
							<TableRow>
								<TableHead className="w-1/2">账号</TableHead>
								<TableHead className="w-1/2">数据范围</TableHead>
								{pool && <TableHead>外部人才库</TableHead>}
								<TableHead>角色</TableHead>
								<TableHead>
									<span className="sr-only">操作</span>
								</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{list.rows.map((account) => (
								<TableRow key={account.username}>
									<TableCell cellSlot="title">
										<span className="flex items-center gap-2">
											{accountLabel(account)}
											{account.username === self && (
												<Tag size="small">当前账号</Tag>
											)}
											{account.disabled && <Tag size="small">已停用</Tag>}
										</span>
									</TableCell>
									<TableCell cellLabel="数据范围">
										<ScopeCell account={account} />
									</TableCell>
									{pool && (
										<TableCell
											cellLabel="外部人才库"
											className="whitespace-nowrap"
										>
											{POOL_ACCESS_LABEL[account.poolAccess]}
										</TableCell>
									)}
									<TableCell cellLabel="角色" className="whitespace-nowrap">
										{account.admin ? "管理员" : "普通用户"}
									</TableCell>
									<TableCell cellSlot="extra">
										{account.username !== self && (
											<AccountRowMenu
												account={account}
												pool={pool}
												onDisable={() => disable(account)}
												onEnable={() => void enable(account)}
												onGrant={() => grant(account)}
												onReset={() => reset(account)}
												onRevoke={() => void revoke(account)}
												onPermissions={() =>
													setDialog({
														orgs: account.orgs,
														poolAccess: account.poolAccess,
														step: "permissions",
														admin: account.admin,
														username: account.username,
													})
												}
											/>
										)}
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				)}
			</ListSurface>
			<AccountModal
				dialog={dialog}
				onClose={() => setDialog(null)}
				onCreate={async (username, name, admin, orgs, poolAccess) => {
					const password = await actions.create(
						username,
						name,
						admin,
						orgs,
						poolAccess,
					);
					if (password === null) return false;
					setDialog({
						issued: { kind: "created", password, username },
						step: "issued",
					});
					return true;
				}}
				onPermissions={actions.setPermissions}
				loadOrgs={actions.orgs}
			/>
		</AdminPage>
	);
}

function ScopeCell({ account }: { account: AccountRow }) {
	if (account.orgs.length === 0)
		return (
			<span className="text-fg-secondary">没有数据范围，看不到任何人</span>
		);
	return (
		<span
			className="flex min-w-0 items-baseline gap-2"
			title={account.orgs.join("\n")}
		>
			<span className="truncate">{account.orgs.map(orgName).join("、")}</span>
			{account.people === 0 && (
				<span className="shrink-0 text-fg-secondary text-xs">范围里没有人</span>
			)}
		</span>
	);
}

function AccountRowMenu({
	account,
	pool,
	onReset,
	onPermissions,
	onGrant,
	onRevoke,
	onDisable,
	onEnable,
}: {
	account: AccountRow;
	pool: boolean;
	onReset: () => void;
	onPermissions: () => void;
	onGrant: () => void;
	onRevoke: () => void;
	onDisable: () => void;
	onEnable: () => void;
}) {
	const items = account.disabled
		? [{ icon: UserCheckIcon, key: "enable", label: "恢复", onClick: onEnable }]
		: [
				{
					icon: KeyRoundIcon,
					key: "reset",
					label: "重置密码",
					onClick: onReset,
				},
				{
					icon: NetworkIcon,
					key: "permissions",
					label: pool ? "修改权限与范围" : "修改数据范围",
					onClick: onPermissions,
				},
				account.admin
					? {
							icon: ShieldMinusIcon,
							key: "revoke",
							label: "取消管理员",
							onClick: onRevoke,
						}
					: {
							icon: ShieldPlusIcon,
							key: "grant",
							label: "设为管理员",
							onClick: onGrant,
						},
				{
					danger: true,
					icon: UserXIcon,
					key: "disable",
					label: "停用",
					onClick: onDisable,
				},
			];
	return (
		<DropdownMenuRoot>
			<DropdownMenuTrigger>
				<ActionIcon
					icon={EllipsisIcon}
					size="small"
					title={`管理 ${account.username}`}
				/>
			</DropdownMenuTrigger>
			<DropdownMenuPortal>
				<DropdownMenuPositioner align="end">
					<DropdownMenuPopup>
						{renderDropdownMenuItems(items)}
					</DropdownMenuPopup>
				</DropdownMenuPositioner>
			</DropdownMenuPortal>
		</DropdownMenuRoot>
	);
}
