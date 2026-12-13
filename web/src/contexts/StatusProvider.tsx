import type { ReactNode } from "react";
import { StatusContext } from "@/contexts/status-context";
import { useSidebarStatus } from "@/hooks/useSidebarStatus";

export function StatusProvider({ children }: { children: ReactNode }) {
  const status = useSidebarStatus();
  return (
    <StatusContext.Provider value={status}>{children}</StatusContext.Provider>
  );
}
