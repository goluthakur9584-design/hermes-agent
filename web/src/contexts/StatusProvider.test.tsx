import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, type StatusResponse } from "@/lib/api";
import { StatusProvider } from "./StatusProvider";
import { useStatus } from "./useStatus";

function setDocumentVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: state,
  });
}

function StatusConsumer({ testId }: { testId: string }) {
  const status = useStatus();
  return <span data-testid={testId}>{status?.gateway_state ?? "loading"}</span>;
}

describe("StatusProvider", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setDocumentVisibility("visible");
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
    setDocumentVisibility("visible");
  });

  it("shares a single /api/status request across multiple consumers", async () => {
    const mockStatus = {
      gateway_state: "running",
      gateway_platforms: {},
    } as unknown as StatusResponse;

    const getStatusSpy = vi
      .spyOn(api, "getStatus")
      .mockResolvedValue(mockStatus);

    render(
      <StatusProvider>
        <StatusConsumer testId="sidebar" />
        <StatusConsumer testId="sessions-page" />
      </StatusProvider>,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(getStatusSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("sidebar").textContent).toBe("running");
    expect(screen.getByTestId("sessions-page").textContent).toBe("running");

    // Pausing when hidden stops background /api/status polling.
    setDocumentVisibility("hidden");
    await act(async () => {
      vi.advanceTimersByTime(30_000);
      await Promise.resolve();
    });
    expect(getStatusSpy).toHaveBeenCalledTimes(1);
  });
});
