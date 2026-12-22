import type { ModuleId } from "#/kernel/modules";
import { ORG_SEPARATOR } from "#/kernel/org";

const MODULES = "coalesce(current_setting('talent.modules', true), '')";

/**
 * 部署启用的模块由 snapshot.declare 写入事务级设置 talent.modules（逗号分隔）；
 * 未声明时一律视为关闭，'*' 仅供审计回看历史记录。
 */
export function moduleEnabledSql(id: ModuleId) {
	return `(${MODULES} = '*' or strpos(',' || ${MODULES} || ',', ',${id},') > 0)`;
}

export function isAdminSql(alias: string) {
	return `${alias}.role = 'admin'`;
}

/** 与 abilitiesOf 一致：外部人才库关闭时，账号上的只读档不限制共享清单协作。 */
export function canCollaborateListSql(alias: string, poolEnabled: boolean) {
	if (!poolEnabled) return "true";
	return `(${isAdminSql(alias)} or ${alias}.external_pool_access <> 'read')`;
}

/** 外部人才库模块权限；u 指当前查看资料的 auth_user。组织范围和账号锁由调用查询限定。 */
export const CAN_READ_POOL = `(${isAdminSql("u")} or u.external_pool_access <> 'none')`;
export const CAN_OPERATE_POOL = `(${isAdminSql("u")} or u.external_pool_access = 'operate')`;

const sep = `'${ORG_SEPARATOR}'`;

export function orgContains(scope: string, path: string) {
	return `starts_with(${path} || ${sep}, ${scope} || ${sep})`;
}

function inScope(account: string, path: string) {
	return `exists(select from account_scope granted where granted.user_id=${account} and ${orgContains("granted.org_path", path)})`;
}

/** 外部资料可见范围是否对账号开放：全公司可见，或账号组织范围覆盖该组织。模块权限在调用方检查。 */
export function rangeVisibleTo(
	account: string,
	visibility: string,
	orgPath: string,
) {
	return `(${visibility}='public' or (${visibility}='org' and ${inScope(account, orgPath)}))`;
}

/**
 * 组织路径是否落在查看者的数据范围内，供按当前查看者过滤整表的视图与策略：account 须与被过滤的行无关，
 * 组织前缀先汇成数组只算一次；逐行的相关子查询会被规划器按行估价，拖偏整条查询的连接方式。
 */
export function orgVisibleToViewer(account: string, orgPath: string) {
	return `${orgPath} || ${sep} ^@ any(array(
		select granted.org_path || ${sep} from account_scope granted where granted.user_id=${account}))`;
}

/** 同 rangeVisibleTo，按当前查看者过滤整表时用。 */
export function rangeVisibleToViewer(
	account: string,
	visibility: string,
	orgPath: string,
) {
	return `(${visibility}='public' or (${visibility}='org' and ${orgVisibleToViewer(account, orgPath)}))`;
}

/** 此人对账号是可跟进的外部候选人：有对其开放的外部资料，且全公司口径下不在职。 */
export function externalTo(account: string, person: string) {
	return `exists(select from profile_source ext where ext.person_id=${person} and ext.source_kind<>'hris'
		and ${rangeVisibleTo(account, "ext.visibility", "ext.org_path")})
		and not exists(select from person hired where hired.person_id=${person} and hired.is_employee)`;
}
