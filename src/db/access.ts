import { ORG_SEPARATOR } from "#/lib/org";

export function isAdminSql(alias: string) {
	return `${alias}.role = 'admin'`;
}

export function canCollaborateListSql(alias: string) {
	return `(${isAdminSql(alias)} or ${alias}.external_pool_access <> 'read')`;
}

/** 权限谓词中的 u 指当前查看资料的 auth_user。组织范围和账号锁由调用查询限定。 */
export const CAN_READ_POOL = `(${isAdminSql("u")} or u.external_pool_access <> 'none')`;
export const CAN_OPERATE_POOL = `(${isAdminSql("u")} or u.external_pool_access = 'operate')`;

const sep = `'${ORG_SEPARATOR}'`;

export function orgContains(scope: string, path: string) {
	return `starts_with(${path} || ${sep}, ${scope} || ${sep})`;
}

function inScope(account: string, path: string) {
	return `exists(select from account_scope s where s.user_id=${account} and ${orgContains("s.org_path", path)})`;
}

// p 为人才池。模块权限在调用方按读取或维护分别检查。
export function poolVisibleTo(account: string) {
	return `(p.visibility='public' or (p.visibility='org' and ${inScope(account, "p.org_path")}))`;
}

export function externalTo(account: string, person: string) {
	return `exists(select from pool_member m join talent_pool p on p.id=m.pool_id
		where m.person_id=${person} and ${poolVisibleTo(account)})
		and not exists(select from employment e where e.person_id=${person} and ${inScope(account, "e.cur_dept_path")})`;
}
