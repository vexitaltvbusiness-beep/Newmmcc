import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { TelegramDropsStudio } from "./TelegramDropsStudio";

const mockToast = vi.fn();

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: mockToast, dismiss: vi.fn(), toasts: [] }),
}));

const defaultConfig = {
  brandName: "FoxyCards",
  botUsername: "OmniMarketCCBot",
  requiredChannelId: "@foxycards_drops",
  requiredChannelTitle: "FoxyCards Drops Channel",
  requiredChannelUrl: "https://t.me/+example",
  requiredGroupId: "",
  requiredGroupUrl: "https://t.me/+example",
  channelAdminIds: "123456",
  requireChannelMembership: true,
  requireGroupMembership: false,
  requireNameKeyword: true,
  requiredNameKeyword: "FoxyCards",
  suspensionDays: 3,
  dropsEnabled: true,
  dailyRewardsEnabled: true,
  referralsEnabled: true,
  claimLimitPerWindow: 1,
  claimWindowHours: 24,
  referralBonusClaims: 1,
  dailyRewardCents: 100,
  dailyReferralExtraCents: 10,
  dailyReferralStartBonusCents: 100,
  autoPostRestock: false,
  autoPostTemplate: "Added {addedCount}",
  postClaimNoticeToChannel: false,
  claimNoticeTemplate: "Claimed",
  channelPostButtonLabel: "Claim",
  channelPostButtonUrl: "",
  channelPostsSilent: false,
  channelProtectContent: false,
  welcomeMessage: "Welcome to {brandName}",
  dropDeliveryHeader: "Your drop",
  dropDeliveryFooter: "Remaining: {remaining}",
  emptyDropsMessage: "Empty",
  limitReachedMessage: "Limit reached",
  btnDailyReward: "Daily reward",
  btnDailyReferrals: "Referrals",
  btnClaimDrops: "Claim Drops",
  btnCreditStatus: "Credit status",
  btnJoinChannel: "Join channel",
  customButtons: [],
};

describe("TelegramDropsStudio", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    mockToast.mockClear();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("renders all 5 customization tabs and saves updated channel settings", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/admin/telegram-drops/config") && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify({ config: defaultConfig, botTokenConfigured: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/admin/telegram-drops/config") && init?.method === "PUT") {
        const sent = JSON.parse(String(init.body || "{}"));
        return new Response(JSON.stringify({ config: sent, botTokenConfigured: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/admin/telegram-drops")) {
        return new Response(
          JSON.stringify({ total: 2, available: 1, claimed: 1, items: [], broadcastHistory: [] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={qc}>
        <TelegramDropsStudio />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByTestId("input-tg-channel-id")).toBeTruthy());

    // Edit Channel ID
    fireEvent.change(screen.getByTestId("input-tg-channel-id"), { target: { value: "@updated_drops" } });
    fireEvent.click(screen.getByTestId("button-save-telegram-config"));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/telegram-drops/config",
        expect.objectContaining({ method: "PUT" }),
      ),
    );

    // Switch across tabs cleanly
    fireEvent.click(screen.getByTestId("tab-telegram-rewards"));
    expect(screen.getByTestId("input-tg-claim-limit")).toBeTruthy();

    fireEvent.click(screen.getByTestId("tab-telegram-messages"));
    expect(screen.getByTestId("textarea-tg-welcome-message")).toBeTruthy();
    fireEvent.click(screen.getByTestId("button-add-custom-tg-btn"));

    fireEvent.click(screen.getByTestId("tab-telegram-broadcast"));
    expect(screen.getByTestId("textarea-tg-broadcast-message")).toBeTruthy();

    fireEvent.click(screen.getByTestId("tab-telegram-inventory"));
    expect(screen.getByTestId("textarea-paste-drops")).toBeTruthy();
  });
});
