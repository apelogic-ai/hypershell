"use client";

import { createContext, useContext, type ReactNode } from "react";

// App-wide state, read once from the session by the signed-in layout.
export interface AppState {
  tenant: { id: string };
  user: { id: string; name?: string; email?: string; providerLabel: string; role: "admin" | "member" };
}

const AppContext = createContext<AppState | undefined>(undefined);

export function AppProvider({ value, children }: { value: AppState; children: ReactNode }) {
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppState {
  const value = useContext(AppContext);
  if (value === undefined) throw new Error("useApp must be used inside AppProvider.");
  return value;
}
