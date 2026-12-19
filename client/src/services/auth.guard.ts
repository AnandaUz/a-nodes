import { getToken, saveUser } from "@services/auth.service";
import api from "@features/core/api";
import { router } from "@/router";
import { renderHeader } from "@/components/header";

const PUBLIC_ROUTES = ["/welcome", "/register"];
export const AUTH_REDIRECT_KEY = "auth_redirect";

export function saveAuthRedirect(): void {
  if (typeof window === "undefined") return;
  const path = window.location.pathname;
  if (path !== "/" && !PUBLIC_ROUTES.includes(path)) {
    sessionStorage.setItem(
      AUTH_REDIRECT_KEY,
      path + window.location.search + window.location.hash,
    );
  }
}

export function clearAuthRedirect(): void {
  if (typeof window === "undefined") return;
  sessionStorage.removeItem(AUTH_REDIRECT_KEY);
}

export function verifyTokenInBackground(): void {
  const token = getToken();
  if (!token) return;

  api
    .fetchWithAuth("/api/auth/verify")
    .then(async (res) => {
      if (res.ok) {
        const data = await res.json();
        if (data.user) {
          saveUser(data.user);
          renderHeader();
          const path = window.location.pathname;
          if (!data.user.isRegistered && path !== "/register") {
            saveAuthRedirect();
            router.gotoPage_register();
          }
        }
      }
    })
    .catch((e) => {
      console.error("Ошибка проверки токена:", e);
    });
}

export function authGuard(): void {
  const token = getToken();
  const path = window.location.pathname;

  const isPublic = PUBLIC_ROUTES.includes(path);

  if (!token && !isPublic) {
    saveAuthRedirect();
    history.replaceState({}, "", "/welcome");
    return;
  }

  if (token && path === "/welcome") {
    const redirectUrl = sessionStorage.getItem("auth_redirect");
    if (redirectUrl) {
      sessionStorage.removeItem("auth_redirect");
      history.replaceState({}, "", redirectUrl);
    } else {
      history.replaceState({}, "", "/");
    }
    return;
  }

  if (token) {
    verifyTokenInBackground();
  }
}
