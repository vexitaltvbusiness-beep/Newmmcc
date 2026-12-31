import React from "react";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
} from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { RulesButton, RulesModal, RULES } from "./RulesModal";
import { VerificationBanner } from "./VerificationBanner";

const mockToast = vi.fn();
const mockMutateAsync = vi.fn();

let mockAuthState: {
  user: { id: number; username: string; role: string } | null;
  isLoading: boolean;
} = {
  user: { id: 10, username: "reseller_user", role: "user" },
  isLoading: false,
};

let mockVerificationState: {
  verification: { adminNote?: string; termMessage?: string } | null;
  isLoading: boolean;
  isApproved: boolean;
  isDenied: boolean;
  isPending: boolean;
  isTermed: boolean;
} = {
  verification: null,
  isLoading: false,
  isApproved: false,
  isDenied: false,
  isPending: false,
  isTermed: false,
};

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({
    toast: mockToast,
    dismiss: vi.fn(),
    toasts: [],
  }),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => mockAuthState,
}));

vi.mock("@/hooks/use-verification", () => ({
  useVerification: () => mockVerificationState,
  useSubmitVerification: () => ({
    mutateAsync: mockMutateAsync,
    isPending: false,
  }),
}));

describe("RulesModal and RulesButton components", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders all store rules inside RulesModal and invokes onClose when closed", () => {
    const onClose = vi.fn();
    render(<RulesModal onClose={onClose} />);

    expect(screen.getByText("Store Rules")).toBeTruthy();
    for (const rule of RULES) {
      expect(screen.getByText(new RegExp(rule.title))).toBeTruthy();
      expect(screen.getByText(rule.body)).toBeTruthy();
    }

    const closeBtn = screen.getByRole("button");
    fireEvent.click(closeBtn);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("opens and closes RulesModal from RulesButton", () => {
    render(<RulesButton />);

    expect(screen.queryByText("Store Rules")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Rules/i }));
    expect(screen.getByText("Store Rules")).toBeTruthy();
  });
});

describe("VerificationBanner component", () => {
  beforeEach(() => {
    mockToast.mockClear();
    mockMutateAsync.mockReset();
    mockAuthState = {
      user: { id: 10, username: "reseller_user", role: "user" },
      isLoading: false,
    };
    mockVerificationState = {
      verification: null,
      isLoading: false,
      isApproved: false,
      isDenied: false,
      isPending: false,
      isTermed: false,
    };
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("returns null for admin users or already approved accounts", () => {
    mockAuthState = {
      user: { id: 1, username: "admin", role: "admin" },
      isLoading: false,
    };
    const { container, rerender } = render(<VerificationBanner />);
    expect(container.innerHTML).toBe("");

    mockAuthState = {
      user: { id: 10, username: "reseller_user", role: "user" },
      isLoading: false,
    };
    mockVerificationState.isApproved = true;
    rerender(<VerificationBanner />);
    expect(container.innerHTML).toBe("");
  });

  it("displays 'Verification Pending' banner when application is under review", () => {
    mockVerificationState.isPending = true;
    render(<VerificationBanner />);

    expect(screen.getByText("Verification Pending")).toBeTruthy();
    expect(
      screen.getByText(/Your application is being reviewed by an admin/i)
    ).toBeTruthy();
  });

  it("displays 'Verification Denied' with adminNote and allows opening the reapply form", () => {
    mockVerificationState.isDenied = true;
    mockVerificationState.verification = {
      adminNote: "Invalid Telegram channel link",
    };

    render(<VerificationBanner />);

    expect(screen.getByText("Verification Denied")).toBeTruthy();
    expect(
      screen.getByText(/Invalid Telegram channel link/i)
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Reapply" }));
    expect(screen.getByText("Account Verification")).toBeTruthy();
  });

  it("displays 'YOU ARE TERMED' banner with termination message when account is termed", () => {
    mockVerificationState.isTermed = true;
    mockVerificationState.verification = {
      termMessage: "Multiple IP sharing detected",
    };

    render(<VerificationBanner />);

    expect(screen.getByText("YOU ARE TERMED")).toBeTruthy();
    expect(screen.getByText("Multiple IP sharing detected")).toBeTruthy();
  });

  it("validates required fields and submits verification application when form is completed", async () => {
    mockMutateAsync.mockResolvedValueOnce({});

    render(<VerificationBanner />);

    fireEvent.click(screen.getByText("VERIFY NOW"));
    expect(screen.getByText("Account Verification")).toBeTruthy();

    // Agree to terms
    fireEvent.click(
      screen.getByText(
        /I have read and agree to the Terms of Service and all Rules above/i
      )
    );

    // Click submit with empty fields -> triggers destructive toast
    fireEvent.click(screen.getByRole("button", { name: /Submit Application/i }));
    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Required",
        description: "Please fill in all fields",
        variant: "destructive",
      })
    );

    // Fill all fields and submit
    fireEvent.change(screen.getByPlaceholderText("@yourusername"), {
      target: { value: "@nexus_reseller" },
    });
    fireEvent.change(
      screen.getByPlaceholderText("https://t.me/+vjdwpaHo_oVlMDNh"),
      {
        target: { value: "https://t.me/nexus_channel" },
      }
    );
    fireEvent.change(screen.getByPlaceholderText("My Resell Channel"), {
      target: { value: "Nexus Official Resell" },
    });

    fireEvent.click(screen.getByRole("button", { name: /Submit Application/i }));

    await waitFor(() =>
      expect(mockMutateAsync).toHaveBeenCalledWith({
        telegramUsername: "@nexus_reseller",
        channelLink: "https://t.me/nexus_channel",
        channelName: "Nexus Official Resell",
        agreedToTerms: true,
      })
    );
    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Application submitted!",
      })
    );
  });
});
