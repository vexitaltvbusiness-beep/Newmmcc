const LEGACY_AUTH_TOKEN_STORAGE_KEY = "nexus_auth_token";

let memoryToken: string | null = null;

// Clear any legacy localStorage token from prior sessions so credentials are kept strictly in memory.
try {
  if (typeof window !== "undefined" && window.localStorage) {
    window.localStorage.removeItem(LEGACY_AUTH_TOKEN_STORAGE_KEY);
  }
} catch {
  // Ignore storage errors in restricted contexts
}

export function getAuthToken(): string | null {
  return memoryToken;
}

export function setAuthToken(token: string | null): void {
  memoryToken = token;
}

export function getAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  const token = getAuthToken();
  const headers: Record<string, string> = { ...(extra ?? {}) };
  if (token) {
    headers["X-Auth-Token"] = token;
    headers["Authorization"] = `Bearer ${token}`;
  }
  return headers;
}
