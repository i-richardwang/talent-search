import { createContext, use } from "react";

/** 当前账号对人才池能做什么，根路由按登录的账号给出；管理员不受跟进保护期的限制。 */
export const PoolPermissions = createContext<{
	operate: boolean;
	assist: boolean;
	admin: boolean;
	viewerId: string | null;
}>({ operate: false, assist: false, admin: false, viewerId: null });
export const usePoolPermissions = () => use(PoolPermissions);
