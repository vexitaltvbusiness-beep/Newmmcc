import type { StateStorage } from "zustand/middleware";

const memoryLocal = new Map<string, string>();
const memorySession = new Map<string, string>();

export function safeLocalGet(key: string): string | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage.getItem(key);
    }
  } catch {
    // Storage access blocked (e.g. third-party iframe / private mode)
  }
  return memoryLocal.get(key) ?? null;
}

export function safeLocalSet(key: string, value: string): void {
  memoryLocal.set(key, value);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // Ignore restricted storage errors
  }
}

export function safeLocalRemove(key: string): void {
  memoryLocal.delete(key);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore restricted storage errors
  }
}

export function safeSessionGet(key: string): string | null {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      return window.sessionStorage.getItem(key);
    }
  } catch {
    // Ignore restricted storage errors
  }
  return memorySession.get(key) ?? null;
}

export function safeSessionSet(key: string, value: string): void {
  memorySession.set(key, value);
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      window.sessionStorage.setItem(key, value);
    }
  } catch {
    // Ignore restricted storage errors
  }
}

export function safeSessionRemove(key: string): void {
  memorySession.delete(key);
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // Ignore restricted storage errors
  }
}

export const safeZustandStorage: StateStorage = {
  getItem: (name) => safeLocalGet(name),
  setItem: (name, value) => safeLocalSet(name, value),
  removeItem: (name) => safeLocalRemove(name),
};
