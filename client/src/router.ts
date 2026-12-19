import { Router } from "@/lib/router/router";
import { getToken, getUser } from "@/services/auth.service";
import {
  authGuard,
  clearAuthRedirect,
  saveAuthRedirect,
} from "@/services/auth.guard";
import api from "@/features/core/api";
import { breadcrumbsService } from "@/features/breadcrumbs/breadcrumbsService";
import { renderHeader } from "@/components/header";

export class AppRouter extends Router {
  private renderGeneration = 0;

  override async render(): Promise<void> {
    const generation = ++this.renderGeneration;
    authGuard();
    await super.render();
    if (this.renderGeneration !== generation) return;
    renderHeader();
    const path = window.location.pathname;
    const user = getUser();
    const isHome =
      path === "/" ||
      path === "/welcome" ||
      path === "/register" ||
      Boolean(
        user?.settings?.homeId && path === `/desk/${user.settings.homeId}`,
      );

    if (isHome) {
      breadcrumbsService.clear();
    } else if (path === "/settings") {
      breadcrumbsService.setItems([{ id: "settings", title: "Настройки" }]);
    } else if (path === "/admin") {
      breadcrumbsService.setItems([{ id: "admin", title: "Панель администратора" }]);
    } else if (path === "/news") {
      breadcrumbsService.setItems([{ id: "news", title: "Новости" }]);
    }
    if (getToken()) {
      api.fetchWithAuth("/api/users/pageview", { method: "POST" }).catch(() => {});
    }
  }

  override checkRedirect(path: string): string {
    if (path === "/") {
      const user = getUser();
      if (user?.settings?.homeId) {
        const targetPath = `/desk/${user.settings.homeId}`;
        history.replaceState({}, "", targetPath);
        path = targetPath;
      }
    }
    return path;
  }

  gotoPage_welcome(): void {
    this.navigate("/welcome");
  }

  gotoPage_register(): void {
    this.navigate("/register");
  }

  gotoPage_home(): void {
    this.navigate("/");
  }

  gotoRedirectOrHome(): void {
    const redirectUrl = sessionStorage.getItem("auth_redirect");
    if (redirectUrl) {
      sessionStorage.removeItem("auth_redirect");
      this.navigate(redirectUrl);
    } else {
      this.gotoPage_home();
    }
  }
}

export const router = new AppRouter();

if (typeof window !== "undefined") {
  window.addEventListener("auth:logout", (e: Event) => {
    const detail = (e as CustomEvent<{ reason?: "expired" | "manual" }>).detail;
    if (detail?.reason === "manual") {
      clearAuthRedirect();
    } else {
      saveAuthRedirect();
    }
    router.gotoPage_welcome();
  });

  window.addEventListener("auth:login", (e: Event) => {
    const customEvent = e as CustomEvent<{ isNew?: boolean; user?: { isRegistered?: boolean } }>;
    const detail = customEvent.detail;
    if (detail?.isNew || !detail?.user?.isRegistered) {
      router.gotoPage_register();
    } else {
      router.gotoRedirectOrHome();
    }
  });
}
