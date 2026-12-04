import { createContext, use } from "react";

export const PoolPermissions = createContext<{
	operate: boolean;
	assist: boolean;
	admin: boolean;
	viewerId: string | null;
}>({ operate: false, assist: false, admin: false, viewerId: null });
export const usePoolPermissions = () => use(PoolPermissions);
