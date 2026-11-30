import { createContext, use } from "react";
export const PoolPermissions = createContext({ operate: false, assist: false });
export const usePoolPermissions = () => use(PoolPermissions);
