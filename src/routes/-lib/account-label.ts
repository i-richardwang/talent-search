import { dots } from "#/lib/format";

/** 一个账号写成「显示名称 · 用户名」；两者一样时只写一次。 */
export function accountLabel(account: {
	name: string | null;
	username: string | null;
}) {
	const { name, username } = account;
	return name === username ? (name ?? "") : dots(name, username);
}
