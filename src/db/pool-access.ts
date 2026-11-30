/** 权限谓词中的 u 指当前查看资料的 auth_user。组织范围和账号锁由调用查询限定。 */
export const CAN_READ_POOL =
	"(u.role = 'admin' or u.external_pool_access <> 'none')";
export const CAN_OPERATE_POOL =
	"(u.role = 'admin' or u.external_pool_access = 'operate')";
