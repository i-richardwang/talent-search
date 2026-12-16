import { useBlocker } from "@tanstack/react-router";
import { CircleCheckIcon } from "lucide-react";
import { useState } from "react";
import { useDeployment } from "#/components/deployment-context";
import { OrgPicker, useOrganizationDirectory } from "#/components/org-picker";
import { Block } from "#/components/ui/block";
import { Button } from "#/components/ui/button";
import { CopyButton } from "#/components/ui/copy-button";
import { Form } from "#/components/ui/form";
import { Icon } from "#/components/ui/icon";
import { Input } from "#/components/ui/input";
import { Modal, ModalBody, ModalFooter } from "#/components/ui/modal";
import { Radio, RadioGroup } from "#/components/ui/radio";
import { toast } from "#/components/ui/toast";
import {
	NAME_MAX,
	POOL_ACCESS,
	POOL_ACCESS_LABEL,
	type PoolAccess,
	poolAccessOf,
	usernameOf,
} from "#/kernel/auth";
import type { OrgNode } from "#/kernel/org";

type IssuedPassword = {
	kind: "created" | "reset";
	username: string;
	password: string;
};

/** 返回 false 表示用户名已被占用，弹窗保持在填写步骤。 */
type SubmitAccount = (
	username: string,
	name: string,
	admin: boolean,
	orgs: string[],
	poolAccess: PoolAccess,
) => Promise<boolean>;

type SubmitPermissions = (
	username: string,
	orgs: string[],
	poolAccess: PoolAccess,
) => Promise<void>;

export type AccountDialog =
	| { step: "create" }
	| {
			step: "permissions";
			admin: boolean;
			username: string;
			orgs: string[];
			poolAccess: PoolAccess;
	  }
	| { step: "issued"; issued: IssuedPassword };

const TITLES = {
	create: "新建账号",
	created: "新建账号",
	reset: "重置密码",
} as const;

/** 不开外部人才库时账号只设数据范围。 */
const permissionsTitle = (pool: boolean) => (pool ? "权限与范围" : "数据范围");

export function AccountModal({
	dialog,
	loadOrgs,
	onClose,
	onCreate,
	onPermissions,
}: {
	dialog: AccountDialog | null;
	loadOrgs: () => Promise<OrgNode[]>;
	onClose: () => void;
	onCreate: SubmitAccount;
	onPermissions: SubmitPermissions;
}) {
	// 缓存最后一次非空 dialog，保证关闭过渡动画期间内容不提前卸载。
	const [view, setView] = useState({ dialog, session: 0 });
	if (dialog && dialog !== view.dialog)
		setView({ dialog, session: view.session + 1 });
	const shown = view.dialog;
	const { pool } = useDeployment().modules;
	const [busy, setBusy] = useState(false);
	useBlocker({
		disabled: !busy,
		enableBeforeUnload: busy,
		shouldBlockFn: () => busy,
	});
	const title =
		shown?.step === "issued"
			? TITLES[shown.issued.kind]
			: shown?.step === "permissions"
				? permissionsTitle(pool)
				: TITLES.create;
	async function submit<T>(write: () => Promise<T>): Promise<T> {
		setBusy(true);
		try {
			return await write();
		} finally {
			setBusy(false);
		}
	}

	return (
		<Modal
			afterClose={() => setView((current) => ({ ...current, dialog: null }))}
			width={480}
			closable={!busy}
			onCancel={onClose}
			open={dialog !== null}
			title={title}
		>
			{shown?.step === "create" && (
				<NewAccountForm
					busy={busy}
					onCancel={onClose}
					onCreate={(...input) => submit(() => onCreate(...input))}
					key={view.session}
					loadOrgs={loadOrgs}
					pool={pool}
				/>
			)}
			{shown?.step === "permissions" && (
				<PermissionsForm
					busy={busy}
					initial={shown.orgs}
					admin={shown.admin}
					initialAccess={shown.poolAccess}
					onClose={onClose}
					key={view.session}
					loadOrgs={loadOrgs}
					onPermissions={(orgs, access) =>
						submit(() => onPermissions(shown.username, orgs, access))
					}
					pool={pool}
					username={shown.username}
				/>
			)}
			{shown?.step === "issued" && (
				<Issued issued={shown.issued} onDone={onClose} />
			)}
		</Modal>
	);
}

function AccessFields({
	value,
	onChange,
	disabled,
}: {
	value: PoolAccess;
	onChange: (v: PoolAccess) => void;
	disabled: boolean;
}) {
	return (
		<Form.Field
			label="外部人才库权限"
			desc="可维护才能上传简历、登记联系和跟进候选人；管理员始终可维护。"
		>
			<div className="flex flex-col gap-2">
				<div className="flex gap-2">
					<Button
						disabled={disabled}
						size="small"
						onClick={() => onChange("none")}
					>
						纯内部盘点（COE）
					</Button>
					<Button
						disabled={disabled}
						size="small"
						onClick={() => onChange("operate")}
					>
						招聘 / HRBP
					</Button>
				</div>
				<RadioGroup
					disabled={disabled}
					value={value}
					onChange={(v) => onChange(poolAccessOf(v))}
					className="flex gap-4"
				>
					{POOL_ACCESS.map((key) => (
						<Radio key={key} value={key}>
							{POOL_ACCESS_LABEL[key]}
						</Radio>
					))}
				</RadioGroup>
			</div>
		</Form.Field>
	);
}
const SCOPE_DESC = "这个账号能搜到、能看到的人：此刻在这些组织里的员工";

function NewAccountForm({
	onCreate,
	onCancel,
	busy,
	loadOrgs,
	pool,
}: {
	onCreate: SubmitAccount;
	onCancel: () => void;
	busy: boolean;
	loadOrgs: () => Promise<OrgNode[]>;
	pool: boolean;
}) {
	const [access, setAccess] = useState<PoolAccess>(pool ? "operate" : "none");
	const [admin, setAdmin] = useState(false);
	const [orgs, setOrgs] = useState<string[]>([]);
	const { picker } = useOrganizationDirectory(loadOrgs);

	return (
		<Form
			className="min-h-0 flex-auto gap-0"
			layout="vertical"
			onFormSubmit={async (fields) => {
				if (busy) return;
				const username = usernameOf(String(fields.username ?? ""));
				if (!username)
					return void toast.error(
						"用户名须为 3–30 个英文字母、数字、下划线或点",
					);
				if (orgs.length === 0)
					return void toast.error("选好这个账号的数据范围再建");
				try {
					const name = String(fields.name ?? "").trim();
					if (!(await onCreate(username, name, admin, orgs, access)))
						toast.error(`用户名 ${username} 已被占用，换一个再建`);
				} catch {
					toast.error("账号没有建成，请稍后重试");
				}
			}}
		>
			<ModalBody className="flex flex-col gap-5">
				<Form.Field
					desc="登录时用，3–30 个英文字母、数字、下划线或点，不分大小写"
					label="用户名"
					name="username"
				>
					<Input
						autoComplete="off"
						disabled={busy}
						maxLength={30}
						name="username"
						required
					/>
				</Form.Field>
				<Form.Field desc="不填就用用户名" label="显示名称" name="name">
					<Input
						autoComplete="off"
						disabled={busy}
						maxLength={NAME_MAX}
						name="name"
					/>
				</Form.Field>
				<Form.Field
					desc="管理员能看任务和审计，能管理除自己以外的全部账号"
					label="角色"
					name="role"
				>
					<RadioGroup
						className="flex gap-6"
						value={admin ? "admin" : "user"}
						onChange={(v) => {
							setAdmin(v === "admin");
							if (pool && v === "admin") setAccess("operate");
						}}
						disabled={busy}
						name="role"
					>
						<Radio value="user">普通用户</Radio>
						<Radio value="admin">管理员</Radio>
					</RadioGroup>
				</Form.Field>
				{pool && (
					<AccessFields
						value={access}
						onChange={setAccess}
						disabled={busy || admin}
					/>
				)}
				<Form.Field desc={SCOPE_DESC} label="数据范围">
					<OrgPicker
						disabled={busy}
						{...picker}
						onChange={setOrgs}
						value={orgs}
					/>
				</Form.Field>
			</ModalBody>
			<ModalFooter bordered>
				<Button disabled={busy} onClick={onCancel}>
					取消
				</Button>
				<Button htmlType="submit" loading={busy} type="primary">
					新建账号
				</Button>
			</ModalFooter>
		</Form>
	);
}

function PermissionsForm({
	username,
	initial,
	admin,
	initialAccess,
	loadOrgs,
	onPermissions,
	onClose,
	busy,
	pool,
}: {
	username: string;
	initial: string[];
	admin: boolean;
	initialAccess: PoolAccess;
	loadOrgs: () => Promise<OrgNode[]>;
	onPermissions: (orgs: string[], poolAccess: PoolAccess) => Promise<void>;
	onClose: () => void;
	busy: boolean;
	pool: boolean;
}) {
	const [access, setAccess] = useState<PoolAccess>(
		admin ? "operate" : initialAccess,
	);
	const [orgs, setOrgs] = useState(initial);
	const { picker } = useOrganizationDirectory(loadOrgs);
	return (
		<>
			<ModalBody className="flex flex-col gap-4">
				{pool && (
					<AccessFields
						value={access}
						onChange={setAccess}
						disabled={busy || admin}
					/>
				)}
				<p className="text-fg-secondary text-sm">
					{username} {SCOPE_DESC}。改完对方下一次搜索、打开详情就按新的范围。
				</p>
				<OrgPicker
					disabled={busy}
					{...picker}
					onChange={setOrgs}
					value={orgs}
				/>
			</ModalBody>
			<ModalFooter bordered>
				<Button disabled={busy} onClick={onClose}>
					取消
				</Button>
				<Button
					disabled={orgs.length === 0}
					loading={busy}
					onClick={async () => {
						if (busy || orgs.length === 0) return;
						try {
							// 不开外部人才库时原样写回账号已有的档位，日后启用时授权还在。
							await onPermissions(orgs, pool ? access : initialAccess);
							onClose();
						} catch {
							toast.error(`${permissionsTitle(pool)}没有改成，请稍后重试`);
						}
					}}
					type="primary"
				>
					保存
				</Button>
			</ModalFooter>
		</>
	);
}

function Issued({
	issued,
	onDone,
}: {
	issued: IssuedPassword;
	onDone: () => void;
}) {
	return (
		<>
			<ModalBody className="flex flex-col gap-4">
				<p className="flex items-center gap-2 font-medium">
					<Icon className="text-success" icon={CircleCheckIcon} size="small" />
					{issued.kind === "reset"
						? `已重置 ${issued.username} 的密码`
						: `已建好 ${issued.username} 的账号`}
				</p>
				<Block
					align="center"
					className="px-3 py-2.5"
					gap={8}
					horizontal
					variant="outlined"
				>
					<code className="min-w-0 flex-1 break-all font-mono text-xs">
						{issued.password}
					</code>
					<CopyButton content={issued.password} size="small" title="复制密码" />
				</Block>
				<p className="text-fg-secondary text-xs">
					{issued.kind === "reset" ? "原来的登录都已退出。" : ""}
					密码只显示这一次，关上之后取不回来，请现在复制交给对方。对方登录后点导航栏左上角自己的名字，可以改成自己的密码。
				</p>
			</ModalBody>
			<ModalFooter bordered>
				<Button onClick={onDone} type="primary">
					完成
				</Button>
			</ModalFooter>
		</>
	);
}
