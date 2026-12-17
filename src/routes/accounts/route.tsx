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
import {
	listSearchParams,
	useListPending,
	useTargetQuery,
} from "../-components/admin-page";
import { titled } from "../-lib/page-title";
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
	const pending = useListPending("/accounts");
	const targetQuery = useTargetQuery("/accounts");
	const { self } = Route.useRouteContext();
	const router = useRouter();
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
			await router.invalidate();
		},
		orgs: () => organizationTree(),
		setAdmin: async (username, admin) => {
			await setAccountRole({ data: { admin, username } });
			await router.invalidate();
		},
		setDisabled: async (username, disabled) => {
			await setAccountDisabled({ data: { disabled, username } });
			await router.invalidate();
		},
	};
	return (
		<AccountsPage
			actions={actions}
			list={list}
			pending={pending}
			q={q}
			self={self}
			targetQuery={targetQuery ?? q}
		/>
	);
}
