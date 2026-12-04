import { dots } from "#/lib/format";

export function accountLabel(account: {
	name: string | null;
	username: string | null;
}) {
	const { name, username } = account;
	return name === username ? (name ?? "") : dots(name, username);
}
