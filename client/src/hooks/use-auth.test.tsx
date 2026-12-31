import React, { type ReactNode } from "react";
import { renderHook, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useAuth } from "./use-auth";
import { api } from "@shared/routes";
import type { User } from "@shared/schema";

const mockToast = vi.fn();

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({
    toast: mockToast,
    dismiss: vi.fn(),
    toasts: [],
  }),
  toast: (...args: unknown[]) => mockToast(...args),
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

const sampleAuthenticatedUser: User = {
  id: 42,
  username: "nexus_operator",
  email: "operator@nexuscc.com",
  role: "user",
  isBanned: false,
  isWorker: false,
  termsAcceptedAt: new Date("2026-01-15T00:00:00.000Z"),
  balance: 125000,
  protectedBalance: 15000,
  lastDailySpin: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  telegramUsername: "@nexus_op",
  password: "",
  loginCode: "NX-4242",
};

describe("useAuth hook", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    mockToast.mockClear();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe("current user query (GET /api/user)", () => {
    it("fetches and returns the authenticated user when /api/user responds 200 OK", async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(JSON.stringify(sampleAuthenticatedUser), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );
      globalThis.fetch = fetchMock;

      const queryClient = createTestQueryClient();
      const { result } = renderHook(() => useAuth(), {
        wrapper: createWrapper(queryClient),
      });

      await waitFor(() => expect(result.current.isLoading).toBe(false));

      expect(fetchMock).toHaveBeenCalledWith(
        api.auth.me.path,
        expect.objectContaining({
          credentials: "include",
          signal: expect.any(AbortSignal),
        })
      );
      expect(result.current.isError).toBe(false);
      expect(result.current.user).toMatchObject({
        id: 42,
        username: "nexus_operator",
        email: "operator@nexuscc.com",
        balance: 125000,
      });
    });

    it("returns null when /api/user responds with 401 Unauthorized", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: "Unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        })
      );

      const queryClient = createTestQueryClient();
      const { result } = renderHook(() => useAuth(), {
        wrapper: createWrapper(queryClient),
      });

      await waitFor(() => expect(result.current.isLoading).toBe(false));

      expect(result.current.isError).toBe(false);
      expect(result.current.user).toBeNull();
    });

    it("sets isError when /api/user responds with 500 Server Error", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response("Internal Server Error", { status: 500 })
      );

      const queryClient = createTestQueryClient();
      const { result } = renderHook(() => useAuth(), {
        wrapper: createWrapper(queryClient),
      });

      await waitFor(() => expect(result.current.isLoading).toBe(false));

      expect(result.current.isError).toBe(true);
      expect(result.current.user).toBeUndefined();
    });

    it("sets isError when fetch throws a network error", async () => {
      globalThis.fetch = vi
        .fn()
        .mockRejectedValue(new TypeError("Failed to fetch"));

      const queryClient = createTestQueryClient();
      const { result } = renderHook(() => useAuth(), {
        wrapper: createWrapper(queryClient),
      });

      await waitFor(() => expect(result.current.isLoading).toBe(false));

      expect(result.current.isError).toBe(true);
      expect(result.current.user).toBeUndefined();
    });

    it("refetches user state when retryAuth is called", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 401 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify(sampleAuthenticatedUser), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
        );
      globalThis.fetch = fetchMock;

      const queryClient = createTestQueryClient();
      const { result } = renderHook(() => useAuth(), {
        wrapper: createWrapper(queryClient),
      });

      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.user).toBeNull();

      await act(async () => {
        await result.current.retryAuth();
      });

      await waitFor(() =>
        expect(result.current.user?.username).toBe("nexus_operator")
      );
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  describe("login mutation (POST /api/login)", () => {
    it("logs in an existing user, updates query cache, and displays welcome toast", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 401 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify(sampleAuthenticatedUser), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
        );
      globalThis.fetch = fetchMock;

      const queryClient = createTestQueryClient();
      const { result } = renderHook(() => useAuth(), {
        wrapper: createWrapper(queryClient),
      });

      await waitFor(() => expect(result.current.isLoading).toBe(false));

      const credentials = {
        email: "operator@nexuscc.com",
        password: "StrongPassword!234",
        rememberMe: true,
      };

      let loggedInUser: User | undefined;
      await act(async () => {
        loggedInUser = await result.current.login(credentials);
      });

      expect(fetchMock).toHaveBeenNthCalledWith(2, api.auth.login.path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(credentials),
        credentials: "include",
      });
      expect(loggedInUser).toMatchObject({
        id: 42,
        username: "nexus_operator",
      });
      expect(mockToast).toHaveBeenCalledWith({ title: "Welcome back!" });
    });

    it("rejects with server error message and triggers destructive toast on 401 failure", async () => {
      globalThis.fetch = vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 401 }))
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ message: "Invalid email or password" }),
            {
              status: 401,
              headers: { "Content-Type": "application/json" },
            }
          )
        );

      const queryClient = createTestQueryClient();
      const { result } = renderHook(() => useAuth(), {
        wrapper: createWrapper(queryClient),
      });

      await waitFor(() => expect(result.current.isLoading).toBe(false));

      await expect(
        act(async () => {
          await result.current.login({
            email: "operator@nexuscc.com",
            password: "wrong-password",
          });
        })
      ).rejects.toThrow("Invalid email or password");

      expect(mockToast).toHaveBeenCalledWith({
        title: "Login failed",
        description: "Invalid email or password",
        variant: "destructive",
      });
    });

    it("synchronizes user state and in-memory auth token immediately after sign-in API success without logging sensitive user PII", async () => {
      const consoleInfoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 401 }))
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              ...sampleAuthenticatedUser,
              authToken: "diag-token-123",
            }),
            {
              status: 200,
              headers: {
                "Content-Type": "application/json",
                "X-Auth-Token": "diag-token-123",
              },
            }
          )
        );
      globalThis.fetch = fetchMock;

      const queryClient = createTestQueryClient();
      const { result } = renderHook(() => useAuth(), {
        wrapper: createWrapper(queryClient),
      });

      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.user).toBeNull();

      await act(async () => {
        await result.current.login({
          email: "operator@nexuscc.com",
          password: "StrongPassword!234",
        });
      });

      expect(consoleInfoSpy).not.toHaveBeenCalled();

      // Verify both query cache and hook state immediately hold the authenticated user
      expect(queryClient.getQueryData([api.auth.me.path])).toMatchObject({
        id: 42,
        email: "operator@nexuscc.com",
      });
      expect(result.current.user).toMatchObject({
        id: 42,
        username: "nexus_operator",
      });
      expect(window.localStorage.getItem("nexus_auth_token")).toBeNull();
    });
  });

  describe("register mutation (POST /api/register)", () => {
    it("registers a new user and updates the [api.auth.me.path] query cache on success", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 401 })) // initial /api/user
        .mockResolvedValueOnce(
          new Response(JSON.stringify(sampleAuthenticatedUser), {
            status: 201,
            headers: { "Content-Type": "application/json" },
          })
        );
      globalThis.fetch = fetchMock;

      const queryClient = createTestQueryClient();
      const { result } = renderHook(() => useAuth(), {
        wrapper: createWrapper(queryClient),
      });

      await waitFor(() => expect(result.current.isLoading).toBe(false));

      const payload = {
        email: "operator@nexuscc.com",
        password: "StrongPassword!234",
        agreedToTerms: true as const,
      };

      let registeredUser: User | undefined;
      await act(async () => {
        registeredUser = await result.current.register(payload);
      });

      expect(fetchMock).toHaveBeenNthCalledWith(2, api.auth.register.path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        credentials: "include",
      });
      expect(registeredUser).toMatchObject({
        id: 42,
        email: "operator@nexuscc.com",
      });

      const cached = queryClient.getQueryData<User>([api.auth.me.path]);
      expect(cached).toMatchObject({
        id: 42,
        username: "nexus_operator",
      });
    });

    it("surfaces server JSON error message and displays destructive toast on 400 failure", async () => {
      globalThis.fetch = vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 401 }))
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ message: "Email is already registered" }),
            {
              status: 400,
              headers: { "Content-Type": "application/json" },
            }
          )
        );

      const queryClient = createTestQueryClient();
      const { result } = renderHook(() => useAuth(), {
        wrapper: createWrapper(queryClient),
      });

      await waitFor(() => expect(result.current.isLoading).toBe(false));

      await expect(
        act(async () => {
          await result.current.register({
            email: "existing@nexuscc.com",
            password: "StrongPassword!234",
            agreedToTerms: true,
          });
        })
      ).rejects.toThrow("Email is already registered");

      expect(mockToast).toHaveBeenCalledWith({
        title: "Registration failed",
        description: "Email is already registered",
        variant: "destructive",
      });
    });

    it("falls back to status-coded message when server returns HTML or empty error body", async () => {
      globalThis.fetch = vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 401 }))
        .mockResolvedValueOnce(
          new Response("<html>502 Bad Gateway</html>", { status: 502 })
        );

      const queryClient = createTestQueryClient();
      const { result } = renderHook(() => useAuth(), {
        wrapper: createWrapper(queryClient),
      });

      await waitFor(() => expect(result.current.isLoading).toBe(false));

      await expect(
        act(async () => {
          await result.current.register({
            email: "new@nexuscc.com",
            password: "StrongPassword!234",
            agreedToTerms: true,
          });
        })
      ).rejects.toThrow("Registration failed (502)");

      expect(mockToast).toHaveBeenCalledWith({
        title: "Registration failed",
        description: "Registration failed (502)",
        variant: "destructive",
      });
    });
  });

  describe("logout mutation (POST /api/logout)", () => {
    it("clears query cache and displays 'Logged out' toast on successful logout", async () => {
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url === api.auth.logout.path) {
          return new Response(JSON.stringify({ message: "Logged out" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify(sampleAuthenticatedUser), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      });
      globalThis.fetch = fetchMock;

      const queryClient = createTestQueryClient();
      const clearSpy = vi.spyOn(queryClient, "clear");
      const setQueryDataSpy = vi.spyOn(queryClient, "setQueryData");

      const { result } = renderHook(() => useAuth(), {
        wrapper: createWrapper(queryClient),
      });

      await waitFor(() => expect(result.current.isLoading).toBe(false));

      await act(async () => {
        await result.current.logout();
      });

      expect(fetchMock).toHaveBeenCalledWith(api.auth.logout.path, {
        method: "POST",
        credentials: "include",
      });
      expect(setQueryDataSpy).toHaveBeenCalledWith([api.auth.me.path], null);
      expect(clearSpy).toHaveBeenCalledTimes(1);
      expect(mockToast).toHaveBeenCalledWith({ title: "Logged out" });
    });

    it("throws a descriptive error when /api/logout responds with non-OK status", async () => {
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url === api.auth.logout.path) {
          return new Response("", { status: 500 });
        }
        return new Response(JSON.stringify(sampleAuthenticatedUser), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      });

      const queryClient = createTestQueryClient();
      const clearSpy = vi.spyOn(queryClient, "clear");

      const { result } = renderHook(() => useAuth(), {
        wrapper: createWrapper(queryClient),
      });

      await waitFor(() => expect(result.current.isLoading).toBe(false));

      await expect(
        act(async () => {
          await result.current.logout();
        })
      ).rejects.toThrow("Logout failed (500)");

      expect(clearSpy).not.toHaveBeenCalled();
    });
  });
});
