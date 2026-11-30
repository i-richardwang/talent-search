import { createContext, useContext } from "react";
export const PoolPermissions = createContext({ operate: false, assist: false });
export const usePoolPermissions = () => useContext(PoolPermissions);
