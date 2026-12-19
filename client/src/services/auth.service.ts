import type { IUser } from "@shared/types";
import {
  STORAGE_KEYS,
  LEGACY_STORAGE_KEYS,
  clearAllAppData,
  cleanupLegacyStorage,
} from "./storage";
import { clearUsersCache } from "./users.service";

if (typeof window !== "undefined") {
  cleanupLegacyStorage();
}

const API_URL = import.meta.env.VITE_API_URL;

export interface AuthResponse {
  token: string;
  refreshToken: string;
  user: IUser;
  isNew: boolean;
}

// --- токены ---

export function saveTokens(token: string, refreshToken?: string): void {
  try {
    localStorage.setItem(STORAGE_KEYS.AUTH_TOKEN, token);
    if (refreshToken) {
      localStorage.setItem(STORAGE_KEYS.AUTH_REFRESH_TOKEN, refreshToken);
    }
    localStorage.removeItem(LEGACY_STORAGE_KEYS.AUTH_TOKEN);
    localStorage.removeItem(LEGACY_STORAGE_KEYS.AUTH_REFRESH_TOKEN);
  } catch {}
}

export function getToken(): string | null {
  return (
    localStorage.getItem(STORAGE_KEYS.AUTH_TOKEN) ??
    localStorage.getItem(LEGACY_STORAGE_KEYS.AUTH_TOKEN)
  );
}

export function getRefreshToken(): string | null {
  return (
    localStorage.getItem(STORAGE_KEYS.AUTH_REFRESH_TOKEN) ??
    localStorage.getItem(LEGACY_STORAGE_KEYS.AUTH_REFRESH_TOKEN)
  );
}

export function clearAuthTokensOnly(): void {
  localStorage.removeItem(STORAGE_KEYS.AUTH_TOKEN);
  localStorage.removeItem(STORAGE_KEYS.AUTH_REFRESH_TOKEN);
  localStorage.removeItem(LEGACY_STORAGE_KEYS.AUTH_TOKEN);
  localStorage.removeItem(LEGACY_STORAGE_KEYS.AUTH_REFRESH_TOKEN);
  clearUsersCache();
}

export async function removeTokens(): Promise<void> {
  clearAuthTokensOnly();
  await clearAllAppData();
}

// --- авторизация ---

export async function googleAuth(credential: string): Promise<AuthResponse> {
  let response: Response;
  try {
    response = await fetch(`${API_URL}/api/auth/google`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential }),
    });
  } catch {
    const msg = "Сервер недоступен. Убедитесь, что бэкенд запущен.";
    alert(msg);
    throw new Error(msg);
  }

  if (response.status === 503) {
    const data = await response.json().catch(() => null);
    const msg = data?.message ?? "База данных недоступна.";
    alert(msg);
    throw new Error(msg);
  }

  if (!response.ok) throw new Error(`Ошибка авторизации: ${response.status}`);

  return response.json() as Promise<AuthResponse>;
}

// --- обновление токена ---

let refreshPromise: Promise<string | null> | null = null;

export async function refreshAccessToken(): Promise<string | null> {
  if (refreshPromise) {
    return refreshPromise;
  }

  const initialRefreshToken = getRefreshToken();
  if (!initialRefreshToken) {
    return null;
  }

  const performRefresh = async (): Promise<string | null> => {
    const currentRefreshToken = getRefreshToken();
    const currentToken = getToken();
    if (
      currentRefreshToken &&
      currentRefreshToken !== initialRefreshToken &&
      currentToken
    ) {
      return currentToken;
    }

    try {
      const response = await fetch(`${API_URL}/api/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          refreshToken: currentRefreshToken || initialRefreshToken,
        }),
      });

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          clearAuthTokensOnly();
          if (typeof window !== "undefined") {
            window.dispatchEvent(
              new CustomEvent("auth:logout", { detail: { reason: "expired" } }),
            );
          }
        }
        return null;
      }

      const data = (await response.json()) as {
        token: string;
        refreshToken?: string;
      };
      saveTokens(data.token, data.refreshToken);
      return data.token;
    } catch (e) {
      console.error("ошибка refresh запроса:", e);
      return null;
    }
  };

  refreshPromise = (async () => {
    try {
      if (
        typeof navigator !== "undefined" &&
        "locks" in navigator &&
        typeof navigator.locks?.request === "function"
      ) {
        return await navigator.locks.request("anodes_auth_refresh", performRefresh);
      }
      return await performRefresh();
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

// --- logout ---

export async function logout(): Promise<void> {
  const token = getToken();
  const refreshToken = getRefreshToken();

  try {
    if (token) {
      await fetch(`${API_URL}/api/auth/logout`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(refreshToken ? { refreshToken } : {}),
      }).catch(() => {});
    }
  } finally {
    removeUser();
    clearUsersCache();
    await clearAllAppData();
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("auth:logout", { detail: { reason: "manual" } }),
      );
    }
  }
}

export function saveUser(user: IUser): void {
  try {
    localStorage.setItem(STORAGE_KEYS.AUTH_USER, JSON.stringify(user));
    localStorage.removeItem(LEGACY_STORAGE_KEYS.AUTH_USER);
  } catch {}
}

export function getUser(): IUser | null {
  const raw =
    localStorage.getItem(STORAGE_KEYS.AUTH_USER) ??
    localStorage.getItem(LEGACY_STORAGE_KEYS.AUTH_USER);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as IUser;
  } catch {
    removeUser();
    return null;
  }
}

export function removeUser(): void {
  localStorage.removeItem(STORAGE_KEYS.AUTH_USER);
  try {
    localStorage.removeItem(LEGACY_STORAGE_KEYS.AUTH_USER);
  } catch {}
}

export async function handleCredential(response: {
  credential: string;
}): Promise<void> {
  const prevUser = getUser();
  const prevUserId = prevUser?.id ?? (prevUser as any)?._id;
  const result = await googleAuth(response.credential);
  const newUserId = result.user?.id ?? (result.user as any)?._id;

  if (prevUserId && newUserId && prevUserId !== newUserId) {
    await clearAllAppData();
  }

  saveTokens(result.token, result.refreshToken);
  saveUser(result.user);

  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("auth:login", { detail: result }));
  }
}

export function loadGsi(): Promise<void> {
  return new Promise((resolve, reject) => {
    if (typeof window === "undefined") return resolve();
    if ((window as any).google?.accounts?.id) return resolve();
    const existing = document.querySelector(
      'script[src="https://accounts.google.com/gsi/client"]',
    );
    if (existing) {
      if ((existing as any).dataset?.loaded === "true") return resolve();
      existing.addEventListener("load", () => resolve());
      existing.addEventListener("error", (err) => {
        existing.remove();
        reject(err);
      });
      return;
    }
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.onload = () => {
      script.dataset.loaded = "true";
      resolve();
    };
    script.onerror = (err) => {
      script.remove();
      reject(err);
    };
    document.head.appendChild(script);
  });
}

export async function initGoogleAuth(): Promise<void> {
  await loadGsi();
  (window as any).google?.accounts?.id?.initialize({
    client_id: import.meta.env.VITE_GOOGLE_CLIENT_ID,
    callback: handleCredential,
  });
}
