import { useEffect, useRef } from "react";

export interface UseVisibilityPollingOptions {
  /**
   * Run the task immediately when polling starts or becomes enabled while the
   * document is visible. Defaults to `true`.
   */
  immediate?: boolean;
  /**
   * Optional key that restarts the polling effect (and triggers an immediate
   * visible run when `immediate` is true) when its value changes.
   */
  resetKey?: unknown;
}

/**
 * Runs an async (or sync) polling task on a fixed interval while the page is
 * visible and `enabled` is true.
 *
 * - Skips scheduled ticks when `document.visibilityState !== "visible"`.
 * - Skips overlapping ticks while a previous task promise is still in flight.
 * - Triggers one immediate refresh when `visibilitychange` returns to
 *   `"visible"` and `enabled` is true.
 */
export function useVisibilityPolling(
  task: () => void | Promise<unknown>,
  intervalMs: number,
  enabled = true,
  options?: UseVisibilityPollingOptions,
) {
  const immediate = options?.immediate ?? true;
  const resetKey = options?.resetKey;

  const taskRef = useRef(task);
  const inFlightRef = useRef(false);

  useEffect(() => {
    taskRef.current = task;
  }, [task]);

  useEffect(() => {
    if (!enabled || intervalMs <= 0) {
      return;
    }

    let cancelled = false;

    const run = () => {
      if (cancelled || inFlightRef.current) {
        return;
      }
      if (
        typeof document !== "undefined" &&
        document.visibilityState !== "visible"
      ) {
        return;
      }

      inFlightRef.current = true;
      let result: unknown;
      try {
        result = taskRef.current();
      } catch {
        inFlightRef.current = false;
        return;
      }

      Promise.resolve(result)
        .catch(() => {})
        .finally(() => {
          inFlightRef.current = false;
        });
    };

    if (immediate) {
      run();
    }

    const timer = window.setInterval(run, intervalMs);
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        run();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [enabled, immediate, intervalMs, resetKey]);
}
