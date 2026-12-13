import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useVisibilityPolling,
  type UseVisibilityPollingOptions,
} from "./useVisibilityPolling";

function setDocumentVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: state,
  });
}

function Harness({
  task,
  intervalMs,
  enabled = true,
  options,
}: {
  task: () => void | Promise<unknown>;
  intervalMs: number;
  enabled?: boolean;
  options?: UseVisibilityPollingOptions;
}) {
  useVisibilityPolling(task, intervalMs, enabled, options);
  return null;
}

describe("useVisibilityPolling (web)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setDocumentVisibility("visible");
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    setDocumentVisibility("visible");
  });

  it("emits zero ticks while the document is hidden", () => {
    setDocumentVisibility("hidden");
    const task = vi.fn();

    render(<Harness task={task} intervalMs={5_000} enabled={true} />);

    expect(task).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(20_000);
    });

    expect(task).not.toHaveBeenCalled();
  });

  it("blocks overlapping ticks while a slow promise is in flight", async () => {
    let resolveFirst: (() => void) | undefined;
    const task = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveFirst = resolve;
        }),
    );

    render(<Harness task={task} intervalMs={5_000} enabled={true} />);

    expect(task).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(15_000);
    });

    // Still only 1 call while the first promise is pending.
    expect(task).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFirst?.();
      await Promise.resolve();
    });

    act(() => {
      vi.advanceTimersByTime(5_000);
    });

    expect(task).toHaveBeenCalledTimes(2);
  });

  it("triggers one immediate refresh when returning to visible while enabled", async () => {
    setDocumentVisibility("hidden");
    const task = vi.fn().mockResolvedValue(undefined);

    render(<Harness task={task} intervalMs={5_000} enabled={true} />);

    expect(task).not.toHaveBeenCalled();

    await act(async () => {
      setDocumentVisibility("visible");
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });

    expect(task).toHaveBeenCalledTimes(1);

    // Going hidden again should not trigger a refresh.
    await act(async () => {
      setDocumentVisibility("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(10_000);
      await Promise.resolve();
    });

    expect(task).toHaveBeenCalledTimes(1);
  });

  it("does not run ticks or visibility refreshes when disabled", () => {
    const task = vi.fn();

    render(<Harness task={task} intervalMs={5_000} enabled={false} />);

    act(() => {
      vi.advanceTimersByTime(15_000);
      setDocumentVisibility("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      setDocumentVisibility("visible");
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(task).not.toHaveBeenCalled();
  });

  it("respects immediate: false while still polling on interval and visibilitychange", async () => {
    const task = vi.fn().mockResolvedValue(undefined);

    render(
      <Harness
        task={task}
        intervalMs={5_000}
        enabled={true}
        options={{ immediate: false }}
      />,
    );

    expect(task).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(5_000);
      await Promise.resolve();
    });

    expect(task).toHaveBeenCalledTimes(1);

    await act(async () => {
      setDocumentVisibility("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      setDocumentVisibility("visible");
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });

    expect(task).toHaveBeenCalledTimes(2);
  });
});
