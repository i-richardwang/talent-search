import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import {
	accountTable,
	createAccount,
	organizationTree,
	resetPassword,
	setAccountDisabled,
	setAccountRole,
	setAccountScope,
} from "#/surfaces/rpc/admin-functions";
import { listSearchParams, useListTarget } from "../-components/admin-page";
import { titled } from "../-lib/page-title";
import { clearCurrentUserCache } from "../-lib/viewer";
import { type AccountActions, AccountsPage } from "./-components/accounts-page";

export const Route = createFileRoute("/accounts")({
	beforeLoad: ({ context }) => {
		if (!context.user?.abilities["account:manage"]) throw redirect({ to: "/" });
		return { self: context.user.username };
	},
	validateSearch: listSearchParams,
	loaderDeps: ({ search }) => ({ page: search.page, q: search.q }),
	loader: ({ deps }) => accountTable({ data: { page: deps.page, q: deps.q } }),
	head: titled("账号"),
	component: Accounts,
});

function Accounts() {
	const list = Route.useLoaderData();
	const { q } = Route.useSearch();
	const target = useListTarget("/accounts");
	const { self } = Route.useRouteContext();
	const router = useRouter();
	// 改的可能就是自己的权限，导航与按钮要跟着变。
	const permissionsChanged = () => {
		clearCurrentUserCache();
		return router.invalidate();
	};
	const actions: AccountActions = {
		create: async (username, name, admin, orgs, poolAccess) => {
			const password = await createAccount({
				data: { admin, name, orgs, username, poolAccess },
			});
			if (password !== null) await router.invalidate();
			return password;
		},
		reset: (username) => resetPassword({ data: { username } }),
		setPermissions: async (username, orgs, poolAccess) => {
			await setAccountScope({ data: { orgs, username, poolAccess } });
			await permissionsChanged();
		},
		orgs: () => organizationTree(),
		setAdmin: async (username, admin) => {
			await setAccountRole({ data: { admin, username } });
			await permissionsChanged();
		},
		setDisabled: async (username, disabled) => {
			await setAccountDisabled({ data: { disabled, username } });
			await permissionsChanged();
		},
	};
	return (
		<AccountsPage
			actions={actions}
			list={list}
			pending={target !== undefined}
			q={q}
			self={self}
			targetQuery={target?.q ?? q}
		/>
	);
}
