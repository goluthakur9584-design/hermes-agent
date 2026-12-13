import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { StatusResponse } from "@/lib/api";
import { useVisibilityPolling } from "@/hooks/useVisibilityPolling";

const POLL_MS = 10_000;

/**
 * Light-weight visibility-aware status poll for the app shell (sidebar and
 * StatusProvider consumers).
 */
export function useSidebarStatus() {
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const next = await api.getStatus();
      if (mountedRef.current) {
        setStatus(next);
      }
    } catch {
      // Keep last known status across transient errors.
    }
  }, []);

  useVisibilityPolling(load, POLL_MS, true);

  return status;
}
