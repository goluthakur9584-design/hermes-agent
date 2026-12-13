import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageHeaderProvider } from "@/contexts/PageHeaderProvider";
import { StatusProvider } from "@/contexts/StatusProvider";
import { SystemActionsProvider } from "@/contexts/SystemActions";
import { I18nProvider } from "@/i18n";
import {
  api,
  type SessionInfo,
  type SessionStoreStats,
  type StatusResponse,
} from "@/lib/api";
import SessionsPage from "./SessionsPage";

vi.mock("@/plugins", () => ({
  PluginSlot: () => null,
}));

function setDocumentVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: state,
  });
}

const SAMPLE_SESSION: SessionInfo = {
  id: "sess-1",
  source: "cli",
  user_id: null,
  model: "gpt-4",
  title: "Sample Session",
  started_at: 1_700_000_000,
  ended_at: 1_700_000_100,
  message_count: 4,
  tool_call_count: 1,
  input_tokens: 100,
  output_tokens: 50,
  is_active: false,
};

function renderSessionsPage() {
  return render(
    <MemoryRouter initialEntries={["/sessions"]}>
      <I18nProvider>
        <SystemActionsProvider>
          <StatusProvider>
            <PageHeaderProvider pluginTabs={[]}>
              <SessionsPage />
            </PageHeaderProvider>
          </StatusProvider>
        </SystemActionsProvider>
      </I18nProvider>
    </MemoryRouter>,
  );
}

describe("SessionsPage shared status and gated overview polling", () => {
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

  it("sends one /api/status request on mount and stops overview polls in list view", async () => {
    const getStatusSpy = vi.spyOn(api, "getStatus").mockResolvedValue({
      gateway_state: "running",
      gateway_platforms: {
        telegram: { state: "connected" },
      },
    } as unknown as StatusResponse);

    const getSessionsSpy = vi
      .spyOn(api, "getSessions")
      .mockResolvedValue({ sessions: [SAMPLE_SESSION], total: 1 });

    vi.spyOn(api, "getSessionStats").mockResolvedValue({
      total: 1,
      active_store: 0,
      archived: 1,
      messages: 4,
      by_source: { cli: 1 },
    } as SessionStoreStats);

    vi.spyOn(api, "getEmptySessionsCount").mockResolvedValue({ count: 0 });

    renderSessionsPage();

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Only one /api/status request from StatusProvider (no duplicate from SessionsPage).
    expect(getStatusSpy).toHaveBeenCalledTimes(1);

    const overviewCallsBefore = getSessionsSpy.mock.calls.filter(
      ([limit]) => limit === 50,
    ).length;
    expect(overviewCallsBefore).toBe(1);

    // Overview mode continues polling api.getSessions(50) every 5s when visible.
    await act(async () => {
      vi.advanceTimersByTime(5_000);
      await Promise.resolve();
      await Promise.resolve();
    });
    const overviewCallsInOverview = getSessionsSpy.mock.calls.filter(
      ([limit]) => limit === 50,
    ).length;
    expect(overviewCallsInOverview).toBe(2);

    // Switch to List view: zero api.getSessions(50) overview polls should fire.
    const listButton = screen.getByRole("radio", { name: /history/i });
    await act(async () => {
      fireEvent.click(listButton);
      await Promise.resolve();
    });

    await act(async () => {
      vi.advanceTimersByTime(20_000);
      await Promise.resolve();
    });

    const overviewCallsAfterList = getSessionsSpy.mock.calls.filter(
      ([limit]) => limit === 50,
    ).length;
    expect(overviewCallsAfterList).toBe(overviewCallsInOverview);
  });
});
