import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageHeaderProvider } from "@/contexts/PageHeaderProvider";
import { I18nProvider } from "@/i18n";
import { api } from "@/lib/api";
import LogsPage from "./LogsPage";

vi.mock("@/plugins", () => ({
  PluginSlot: () => null,
}));

function setDocumentVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: state,
  });
}

function renderLogsPage() {
  return render(
    <MemoryRouter initialEntries={["/logs"]}>
      <I18nProvider>
        <PageHeaderProvider pluginTabs={[]}>
          <LogsPage />
        </PageHeaderProvider>
      </I18nProvider>
    </MemoryRouter>,
  );
}

describe("LogsPage auto-refresh and manual refresh", () => {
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

  it("pauses autoRefresh while hidden and never overlaps slow getLogs responses", async () => {
    const getLogsSpy = vi
      .spyOn(api, "getLogs")
      .mockResolvedValue({ file: "agent", lines: ["INFO boot"], total: 1 });

    renderLogsPage();

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(getLogsSpy).toHaveBeenCalledTimes(1);

    // Turn on autoRefresh.
    const autoRefreshSwitch = screen.getByRole("switch");
    act(() => {
      fireEvent.click(autoRefreshSwitch);
    });

    // Hide the tab: advancing multiple intervals should emit zero requests.
    setDocumentVisibility("hidden");
    await act(async () => {
      vi.advanceTimersByTime(20_000);
      await Promise.resolve();
    });
    expect(getLogsSpy).toHaveBeenCalledTimes(1);

    // Return to visible with a slow response: triggers one refresh, and
    // subsequent ticks while in flight do not overlap.
    let resolveSlow:
      | ((value: { file: string; lines: string[]; total: number }) => void)
      | undefined;
    getLogsSpy.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSlow = resolve;
        }),
    );

    await act(async () => {
      setDocumentVisibility("visible");
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });
    expect(getLogsSpy).toHaveBeenCalledTimes(2);

    await act(async () => {
      vi.advanceTimersByTime(15_000);
      await Promise.resolve();
    });
    expect(getLogsSpy).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveSlow?.({ file: "agent", lines: ["INFO done"], total: 1 });
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      vi.advanceTimersByTime(5_000);
      await Promise.resolve();
    });
    expect(getLogsSpy).toHaveBeenCalledTimes(3);
  });

  it("keeps manual refresh working when autoRefresh is off", async () => {
    const getLogsSpy = vi
      .spyOn(api, "getLogs")
      .mockResolvedValue({ file: "agent", lines: ["INFO line"], total: 1 });

    renderLogsPage();

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getLogsSpy).toHaveBeenCalledTimes(1);

    const refreshButton = screen.getByRole("button", { name: /refresh/i });
    await act(async () => {
      fireEvent.click(refreshButton);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getLogsSpy).toHaveBeenCalledTimes(2);
  });
});
