import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@shared/routes";
import { useToast } from "@/hooks/use-toast";
import { getAuthToken, setAuthToken } from "@/lib/authToken";
import type { User } from "@shared/schema";

async function getResponseMessage(res: Response, fallback: string) {
  const body = await res.text();
  if (!body) return `${fallback} (${res.status})`;
  try {
    const parsed = JSON.parse(body);
    if (typeof parsed?.message === "string" && parsed.message.trim()) return parsed.message;
  } catch {
    // Vercel may return an HTML error page before the request reaches Express.
  }
  return `${fallback} (${res.status})`;
}

export function useAuth() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [, setAuthRevision] = useState(0);

  const {
    data: user,
    isLoading,
    isError,
    refetch,
  } = useQuery({
    queryKey: [api.auth.me.path],
    queryFn: async ({ signal }) => {
      const controller = new AbortController();
      const abortFromQuery = () => controller.abort();
      signal?.addEventListener("abort", abortFromQuery, { once: true });
      const timeout = setTimeout(() => controller.abort(), 10000);
      try {
        const token = getAuthToken();
        const res = await fetch(api.auth.me.path, {
          signal: controller.signal,
          credentials: "include",
          ...(token ? { headers: { "X-Auth-Token": token, Authorization: `Bearer ${token}` } } : {}),
        });
        if (res.status === 401) {
          setAuthToken(null);
          return null;
        }
        if (!res.ok) throw new Error(await getResponseMessage(res, "Failed to fetch user"));
        return api.auth.me.responses[200].parse(await res.json());
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", abortFromQuery);
      }
    },
    retry: false,
    staleTime: 5 * 60 * 1000,
  });

  const loginMutation = useMutation({
    mutationFn: async (data: { email: string; password: string; rememberMe?: boolean }) => {
      const res = await fetch(api.auth.login.path, {
        method: api.auth.login.method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
        credentials: "include",
      });
      if (!res.ok) {
        throw new Error(await getResponseMessage(res, "Login failed"));
      }
      const payload = await res.json();
      const token = res.headers?.get?.("x-auth-token") || (payload as any)?.authToken;
      if (token) setAuthToken(token);

      const parsedUser = api.auth.login.responses[200].parse(payload);
      await queryClient.cancelQueries({ queryKey: [api.auth.me.path] });
      queryClient.setQueryData([api.auth.me.path], parsedUser);
      setAuthRevision((r) => r + 1);

      return parsedUser;
    },
    onSuccess: (data) => {
      queryClient.setQueryData([api.auth.me.path], data);
      setAuthRevision((r) => r + 1);
      toast({ title: "Welcome back!" });
    },
    onError: (error: Error) => {
      toast({ title: "Login failed", description: error.message, variant: "destructive" });
    },
  });

  const registerMutation = useMutation({
    mutationFn: async (data: { email: string; password: string; agreedToTerms: true }) => {
      const res = await fetch(api.auth.register.path, {
        method: api.auth.register.method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
        credentials: "include",
      });
      if (!res.ok) {
        throw new Error(await getResponseMessage(res, "Registration failed"));
      }
      const payload = await res.json();
      const token = res.headers?.get?.("x-auth-token") || (payload as any)?.authToken;
      if (token) setAuthToken(token);
      const registeredUser = payload as User;
      await queryClient.cancelQueries({ queryKey: [api.auth.me.path] });
      queryClient.setQueryData([api.auth.me.path], registeredUser);
      setAuthRevision((r) => r + 1);
      return registeredUser;
    },
    onSuccess: (data) => {
      queryClient.setQueryData([api.auth.me.path], data);
      setAuthRevision((r) => r + 1);
    },
    onError: (error: Error) => {
      toast({ title: "Registration failed", description: error.message, variant: "destructive" });
    },
  });

  const logoutMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(api.auth.logout.path, {
        method: api.auth.logout.method,
        credentials: "include",
      });
      if (!res.ok) throw new Error(await getResponseMessage(res, "Logout failed"));
    },
    onSuccess: () => {
      setAuthToken(null);
      queryClient.setQueryData([api.auth.me.path], null);
      queryClient.clear();
      setAuthRevision((r) => r + 1);
      toast({ title: "Logged out" });
    },
  });

  const cachedUser = queryClient.getQueryData<User | null>([api.auth.me.path]);
  const resolvedUser =
    cachedUser !== undefined
      ? cachedUser
      : user ?? (isError || isLoading ? undefined : null);

  return {
    user: resolvedUser,
    isLoading,
    isError,
    retryAuth: refetch,
    login: loginMutation.mutateAsync,
    register: registerMutation.mutateAsync,
    logout: logoutMutation.mutateAsync,
    isLoggingIn: loginMutation.isPending,
    isRegistering: registerMutation.isPending,
  };
}
