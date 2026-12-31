import React, { type ReactNode } from "react";
import { renderHook, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useOrders, useOrder, useCreateOrder } from "./use-orders";
import { api } from "@shared/routes";

const mockToast = vi.fn();
const mockClearCart = vi.fn();
const mockApplyEarnedPointsToBalance = vi.fn();
const mockCalculateShopRewardPoints = vi.fn();

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({
    toast: mockToast,
    dismiss: vi.fn(),
    toasts: [],
  }),
  toast: (...args: unknown[]) => mockToast(...args),
}));

vi.mock("./use-cart", () => ({
  useCart: () => ({
    items: [],
    clearCart: mockClearCart,
    addItem: vi.fn(),
    removeItem: vi.fn(),
    updateQuantity: vi.fn(),
    setUserId: vi.fn(),
    total: () => 0,
  }),
}));

vi.mock("@/components/GameRewardsBar", () => ({
  applyEarnedPointsToBalance: (...args: unknown[]) =>
    mockApplyEarnedPointsToBalance(...args),
  calculateShopRewardPoints: (...args: unknown[]) =>
    mockCalculateShopRewardPoints(...args),
}));

function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        gcTime: Infinity,
      },
      mutations: {
        retry: false,
      },
    },
  });
}

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  };
}

const sampleOrders = [
  {
    id: 101,
    userId: 42,
    total: 2500,
    status: "completed",
    deliveryContent: "KEY-AAA-111",
    createdAt: "2026-02-01T10:00:00.000Z",
    items: [{ id: 1, variantId: 10, quantity: 1, price: 2500 }],
  },
  {
    id: 102,
    userId: 42,
    total: 5000,
    status: "pending",
    deliveryContent: null,
    createdAt: "2026-02-02T12:00:00.000Z",
    items: [{ id: 2, variantId: 11, quantity: 2, price: 2500 }],
  },
];

describe("Order management hooks (useOrders, useOrder, useCreateOrder)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    mockToast.mockClear();
    mockClearCart.mockClear();
    mockApplyEarnedPointsToBalance.mockReset();
    mockCalculateShopRewardPoints.mockReset();

    mockCalculateShopRewardPoints.mockImplementation(
      (units: number, totalCents: number) =>
        Math.max(units * 1000, Math.round((totalCents / 100) * 100))
    );
    mockApplyEarnedPointsToBalance.mockImplementation(
      (input: { tokens?: number; earnedTokens?: number }) => {
        const addedTokens = input.earnedTokens ?? 0;
        const totalTokens = (input.tokens ?? 1000) + addedTokens;
        return { totalTokens, addedTokens };
      }
    );
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe("useOrders hook (GET /api/orders)", () => {
    it("fetches and returns the user's orders list when response is 200 OK", async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(JSON.stringify(sampleOrders), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );
      globalThis.fetch = fetchMock;

      const queryClient = createTestQueryClient();
      const { result } = renderHook(() => useOrders(), {
        wrapper: createWrapper(queryClient),
      });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(fetchMock).toHaveBeenCalledWith(api.orders.list.path, {
        credentials: "include",
        headers: {},
      });
      expect(result.current.data).toHaveLength(2);
      expect(result.current.data?.[0]).toMatchObject({
        id: 101,
        total: 2500,
        status: "completed",
      });
    });

    it("transitions to error state when GET /api/orders responds with non-OK status", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response("Unauthorized", { status: 401 })
      );

      const queryClient = createTestQueryClient();
      const { result } = renderHook(() => useOrders(), {
        wrapper: createWrapper(queryClient),
      });

      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(result.current.error).toBeInstanceOf(Error);
      expect((result.current.error as Error).message).toBe(
        "Failed to fetch orders"
      );
    });
  });

  describe("useOrder hook (GET /api/orders/:id)", () => {
    it("fetches a single order by id when a valid non-zero id is provided", async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(JSON.stringify(sampleOrders[0]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );
      globalThis.fetch = fetchMock;

      const queryClient = createTestQueryClient();
      const { result } = renderHook(() => useOrder(101), {
        wrapper: createWrapper(queryClient),
      });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(fetchMock).toHaveBeenCalledWith("/api/orders/101", {
        credentials: "include",
        headers: {},
      });
      expect(result.current.data).toMatchObject({
        id: 101,
        deliveryContent: "KEY-AAA-111",
      });
    });

    it("returns null when GET /api/orders/:id responds with 404 Not Found", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: "Order not found" }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        })
      );

      const queryClient = createTestQueryClient();
      const { result } = renderHook(() => useOrder(999), {
        wrapper: createWrapper(queryClient),
      });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(result.current.data).toBeNull();
    });

    it("throws 'Failed to fetch order' when GET /api/orders/:id responds with 500", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response("Server error", { status: 500 })
      );

      const queryClient = createTestQueryClient();
      const { result } = renderHook(() => useOrder(101), {
        wrapper: createWrapper(queryClient),
      });

      await waitFor(() => expect(result.current.isError).toBe(true));
      expect((result.current.error as Error).message).toBe(
        "Failed to fetch order"
      );
    });

    it("does not execute fetch when id is 0 (disabled query)", async () => {
      const fetchMock = vi.fn();
      globalThis.fetch = fetchMock;

      const queryClient = createTestQueryClient();
      const { result } = renderHook(() => useOrder(0), {
        wrapper: createWrapper(queryClient),
      });

      expect(result.current.fetchStatus).toBe("idle");
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe("useCreateOrder hook (POST /api/orders)", () => {
    it("creates an order, filters cardIds, credits reward points, invalidates queries, and clears the cart", async () => {
      const createdOrderResponse = {
        id: 205,
        userId: 42,
        total: 4500,
        status: "completed",
        deliveryContent: "CARD-DATA-1",
        createdAt: "2026-02-10T15:00:00.000Z",
        earnedTokens: 4500,
        tokens: 9500,
      };

      const fetchMock = vi.fn().mockResolvedValue(
        new Response(JSON.stringify(createdOrderResponse), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        })
      );
      globalThis.fetch = fetchMock;

      mockApplyEarnedPointsToBalance.mockReturnValue({
        totalTokens: 9500,
        addedTokens: 4500,
      });

      const queryClient = createTestQueryClient();
      const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

      const { result } = renderHook(() => useCreateOrder(), {
        wrapper: createWrapper(queryClient),
      });

      const orderItems = [
        { variantId: 10, quantity: 2, cardId: 501 },
        { variantId: 12, quantity: 1 },
      ];

      let mutationOutput: unknown;
      await act(async () => {
        mutationOutput = await result.current.mutateAsync(orderItems);
      });

      expect(fetchMock).toHaveBeenCalledWith(api.orders.create.path, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: orderItems,
          cardIds: [501],
        }),
      });

      expect(mutationOutput).toMatchObject({
        id: 205,
        total: 4500,
        earnedTokens: 4500,
        tokens: 9500,
        totalUnits: 3,
      });

      expect(mockCalculateShopRewardPoints).toHaveBeenCalledWith(3, 4500);
      expect(mockApplyEarnedPointsToBalance).toHaveBeenCalledWith({
        tokens: 9500,
        earnedTokens: 4500,
      });

      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: [api.orders.list.path],
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: [api.auth.me.path],
      });
      expect(mockClearCart).toHaveBeenCalledTimes(1);
      expect(mockToast).toHaveBeenCalledWith({
        title: "Order placed!",
        description: "+4,500 Reward Points added! New balance: 9,500 pts.",
      });
    });

    it("uses fallback calculated reward points when server response omits earnedTokens and shows fallback toast when 0 points added", async () => {
      const createdOrderResponse = {
        id: 206,
        userId: 42,
        total: 1500,
        status: "completed",
        deliveryContent: "ITEM-1",
        createdAt: "2026-02-10T16:00:00.000Z",
      };

      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify(createdOrderResponse), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        })
      );

      mockCalculateShopRewardPoints.mockReturnValue(1500);
      mockApplyEarnedPointsToBalance.mockReturnValue({
        totalTokens: 1500,
        addedTokens: 0,
      });

      const queryClient = createTestQueryClient();
      const { result } = renderHook(() => useCreateOrder(), {
        wrapper: createWrapper(queryClient),
      });

      await act(async () => {
        await result.current.mutateAsync([{ variantId: 5, quantity: 1 }]);
      });

      expect(mockCalculateShopRewardPoints).toHaveBeenCalledWith(1, 1500);
      expect(mockApplyEarnedPointsToBalance).toHaveBeenCalledWith({
        tokens: undefined,
        earnedTokens: 1500,
      });
      expect(mockToast).toHaveBeenCalledWith({
        title: "Order placed!",
        description: "Check your orders page for details.",
      });
    });

    it("throws specific validation error message on 400 Bad Request and triggers destructive toast", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ message: "Insufficient wallet balance" }),
          {
            status: 400,
            headers: { "Content-Type": "application/json" },
          }
        )
      );

      const queryClient = createTestQueryClient();
      const { result } = renderHook(() => useCreateOrder(), {
        wrapper: createWrapper(queryClient),
      });

      await expect(
        act(async () => {
          await result.current.mutateAsync([{ variantId: 10, quantity: 1 }]);
        })
      ).rejects.toThrow("Insufficient wallet balance");

      expect(mockClearCart).not.toHaveBeenCalled();
      expect(mockToast).toHaveBeenCalledWith({
        title: "Order failed",
        description: "Insufficient wallet balance",
        variant: "destructive",
      });
    });

    it("falls back to 'Order failed' when 400 response JSON has no message property", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({}), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        })
      );

      const queryClient = createTestQueryClient();
      const { result } = renderHook(() => useCreateOrder(), {
        wrapper: createWrapper(queryClient),
      });

      await expect(
        act(async () => {
          await result.current.mutateAsync([{ variantId: 10, quantity: 1 }]);
        })
      ).rejects.toThrow("Order failed");

      expect(mockToast).toHaveBeenCalledWith({
        title: "Order failed",
        description: "Order failed",
        variant: "destructive",
      });
    });

    it("throws 'Failed to create order' on non-400 server error and shows destructive toast", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response("Internal Server Error", { status: 500 })
      );

      const queryClient = createTestQueryClient();
      const { result } = renderHook(() => useCreateOrder(), {
        wrapper: createWrapper(queryClient),
      });

      await expect(
        act(async () => {
          await result.current.mutateAsync([{ variantId: 10, quantity: 1 }]);
        })
      ).rejects.toThrow("Failed to create order");

      expect(mockClearCart).not.toHaveBeenCalled();
      expect(mockToast).toHaveBeenCalledWith({
        title: "Order failed",
        description: "Failed to create order",
        variant: "destructive",
      });
    });
  });
});
