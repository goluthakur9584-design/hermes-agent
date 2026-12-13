import { useContext } from "react";
import { StatusContext } from "@/contexts/status-context";
import type { StatusResponse } from "@/lib/api";

export function useStatus(): StatusResponse | null {
  return useContext(StatusContext);
}
