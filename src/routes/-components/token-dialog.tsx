import { useBlocker } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Alert } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import { CodeBlock } from "#/components/ui/code-block";
import { Empty } from "#/components/ui/empty";
import { Form } from "#/components/ui/form";
import { Input } from "#/components/ui/input";
import { List, ListItem } from "#/components/ui/list";
import {
	confirmModal,
	Modal,
	ModalBody,
	ModalFooter,
} from "#/components/ui/modal";
import { Radio, RadioGroup } from "#/components/ui/radio";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { toast } from "#/components/ui/toast";
import { useViewerPermissions } from "#/components/viewer-permissions";
import {
	type Abilities,
	canWriteWorkspace,
	TOKEN_LIFETIMES,
	TOKEN_NAME_MAX,
	TOKEN_SCOPE_LABEL,
	TOKEN_SCOPES,
	type TokenLifetime,
	type TokenScope,
} from "#/kernel/auth";
import { dots, localDate } from "#/kernel/format";
import type { TokenSummary } from "#/platform/auth/api-tokens";
import {
	issueApiToken,
	loadApiTokens,
	removeApiToken,
} from "#/surfaces/rpc/workspace-functions";

function tokenCopy(abilities: Abilities) {
	const listRead = abilities["list:read"];
	const listWrite = abilities["list:write"];
	const poolRead = abilities["pool:read"];
	const poolOperate = abilities["pool:operate"];
	const writable = canWriteWorkspace(abilities);
	const readItems = [
		"查人",
		...(listRead ? ["看寻访清单"] : []),
		...(poolOperate
			? ["看外部人才库和跟进"]
			: poolRead
				? ["看外部人才库"]
				: []),
	];
	const writeItems = [
		...(poolOperate ? ["登记联系"] : []),
		...(listWrite ? ["整理寻访清单"] : []),
		...(poolOperate ? ["调整跟进人"] : []),
	];
	const summary = writable
		? [
				"查人",
				...(listWrite ? ["整理寻访清单"] : []),
				...(poolOperate
					? ["登记联系和跟进"]
					: poolRead
						? ["看外部人才库"]
						: []),
			].join("、")
		: readItems.length > 1
			? readItems.join("、")
			: "查人、看档案";
	return {
		writable,
		summary,
		hint: {
			read: `只能${readItems.join("、")}`,
			operate: `还能${writeItems.join("、")}`,
		} satisfies Record<TokenScope, string>,
	};
}

const FOREVER = "forever";

const day = (iso: string) => localDate(new Date(iso));

function statusOf(token: TokenSummary) {
	if (token.status === "revoked") return "已撤销";
	if (token.status === "expired") return "已过期";
	return token.expiresAt ? `${day(token.expiresAt)} 到期` : "长期有效";
}

function connection(token: string) {
	return JSON.stringify(
		{
			mcpServers: {
				"talent-search": {
					type: "http",
					url: `${window.location.origin}/api/mcp/workspace`,
					headers: { Authorization: `Bearer ${token}` },
				},
			},
		},
		null,
		2,
	);
}

export function TokenDialog({
	open,
	onClose,
}: {
	open: boolean;
	onClose: () => void;
}) {
	const [busy, setBusy] = useState(false);
	useBlocker({
		disabled: !busy,
		enableBeforeUnload: busy,
		shouldBlockFn: () => busy,
	});
	return (
		<Modal
			closable={!busy}
			onCancel={onClose}
			open={open}
			title="访问令牌"
			width={640}
		>
			{open && (
				<TokenDialogContent
					busy={busy}
					onBusyChange={setBusy}
					onClose={onClose}
				/>
			)}
		</Modal>
	);
}

function TokenDialogContent({
	busy,
	onBusyChange,
	onClose,
}: {
	busy: boolean;
	onBusyChange: (busy: boolean) => void;
	onClose: () => void;
}) {
	const { abilities } = useViewerPermissions();
	const copy = tokenCopy(abilities);
	const { writable } = copy;
	const [tokens, setTokens] = useState<TokenSummary[] | null>(null);
	const [issued, setIssued] = useState<string | null>(null);
	const [scope, setScope] = useState<TokenScope>("read");
	const [expiresInDays, setExpiresInDays] = useState<TokenLifetime | null>(90);

	async function reload() {
		try {
			setTokens(await loadApiTokens());
		} catch {
			toast.error("令牌列表没有加载出来，请稍后重试");
		}
	}

	useEffect(() => {
		let active = true;
		loadApiTokens()
			.then((list) => {
				if (active) setTokens(list);
			})
			.catch(() => {
				if (active) toast.error("令牌列表没有加载出来，请稍后重试");
			});
		return () => {
			active = false;
		};
	}, []);

	const revoke = (token: TokenSummary) =>
		confirmModal({
			title: `撤销「${token.name}」？`,
			content: "用这个令牌连接的 AI 助手会立即失去访问权限，不能恢复。",
			okText: "撤销",
			onOk: async () => {
				try {
					await removeApiToken({ data: { id: token.id } });
				} catch (error) {
					toast.error("令牌没有撤销成功，请稍后重试");
					throw error;
				}
				await reload();
			},
		});

	return (
		<>
			<ModalBody className="flex flex-col gap-5">
				<Text type="secondary">
					用个人访问令牌把你自己的 AI 助手（如 Claude Code、Codex）通过 MCP
					连到人才搜索，代你{copy.summary}。
					{writable
						? "令牌的权限不会超过你的账号，经它做的每次查看和修改都会记入审计日志。"
						: "令牌只能查看，权限不会超过你的账号，经它做的每次查看都会记入审计日志。"}
				</Text>
				{issued ? (
					<div className="flex flex-col gap-3">
						<Alert
							title="令牌只显示这一次，关闭后无法再查看，请现在复制保存"
							type="warning"
						/>
						<CodeBlock language="令牌">{issued}</CodeBlock>
						<Text size="sm" type="secondary">
							把下面的配置加到 AI 助手的 MCP 设置里即可连接：
						</Text>
						<CodeBlock language="JSON">{connection(issued)}</CodeBlock>
					</div>
				) : (
					<Form
						className="flex flex-col gap-4"
						layout="vertical"
						onFormSubmit={async (fields) => {
							if (busy) return;
							onBusyChange(true);
							try {
								const { token } = await issueApiToken({
									data: {
										name: String(fields.name ?? ""),
										scope: writable ? scope : "read",
										expiresInDays,
									},
								});
								setIssued(token);
								await reload();
							} catch (error) {
								toast.error(
									error instanceof Error && error.message
										? error.message
										: "令牌没有生成，请稍后重试",
								);
							} finally {
								onBusyChange(false);
							}
						}}
					>
						<Form.Field label="名称" name="name">
							<Input
								disabled={busy}
								maxLength={TOKEN_NAME_MAX}
								name="name"
								placeholder="例如：我电脑上的 Claude Code"
								required
							/>
						</Form.Field>
						{writable && (
							<Form.Field desc={copy.hint[scope]} label="权限">
								<RadioGroup
									aria-label="权限"
									className="flex flex-wrap gap-x-4 gap-y-2"
									disabled={busy}
									onChange={(next) =>
										setScope(next === "operate" ? "operate" : "read")
									}
									value={scope}
								>
									{TOKEN_SCOPES.map((s) => (
										<Radio key={s} value={s}>
											{TOKEN_SCOPE_LABEL[s]}
										</Radio>
									))}
								</RadioGroup>
							</Form.Field>
						)}
						<Form.Field label="有效期">
							<RadioGroup
								aria-label="有效期"
								className="flex flex-wrap gap-x-4 gap-y-2"
								disabled={busy}
								onChange={(next) =>
									setExpiresInDays(
										TOKEN_LIFETIMES.find((d) => String(d) === next) ?? null,
									)
								}
								value={expiresInDays === null ? FOREVER : String(expiresInDays)}
							>
								{TOKEN_LIFETIMES.map((days) => (
									<Radio key={days} value={String(days)}>
										{days} 天
									</Radio>
								))}
								<Radio value={FOREVER}>长期有效</Radio>
							</RadioGroup>
						</Form.Field>
						<div>
							<Button htmlType="submit" loading={busy} type="primary">
								生成令牌
							</Button>
						</div>
					</Form>
				)}
				<section aria-label="我的令牌" className="flex flex-col gap-2">
					<Text size="sm" type="secondary" weight="medium">
						我的令牌
					</Text>
					{tokens && tokens.length === 0 ? (
						<Empty title="还没有令牌" />
					) : (
						<List>
							{(tokens ?? []).map((token) => (
								<ListItem
									description={dots(
										`${token.prefix}…`,
										statusOf(token),
										token.lastUsedAt
											? `最近使用 ${day(token.lastUsedAt)}`
											: "还没用过",
									)}
									extra={
										token.status === "active" && (
											<Button onClick={() => revoke(token)} size="small">
												撤销
											</Button>
										)
									}
									key={token.id}
									title={
										<span className="flex flex-wrap items-center gap-2">
											{token.name}
											{writable && (
												<Tag size="small">{TOKEN_SCOPE_LABEL[token.scope]}</Tag>
											)}
										</span>
									}
								/>
							))}
						</List>
					)}
				</section>
			</ModalBody>
			<ModalFooter bordered>
				<Button disabled={busy} onClick={onClose}>
					关闭
				</Button>
				{issued && (
					<Button onClick={() => setIssued(null)} type="primary">
						我已保存
					</Button>
				)}
			</ModalFooter>
		</>
	);
}
