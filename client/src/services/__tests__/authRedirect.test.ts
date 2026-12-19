import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  AUTH_REDIRECT_KEY,
  clearAuthRedirect,
  saveAuthRedirect,
} from "@/services/auth.guard";
import { router } from "@/router";

describe("Сохранение и восстановление URL при повторной авторизации", () => {
  beforeEach(() => {
    sessionStorage.clear();
    history.replaceState({}, "", "/");
    vi.restoreAllMocks();
  });

  it("saveAuthRedirect сохраняет текущий путь, query и hash для защищённых страниц", () => {
    history.replaceState({}, "", "/desk/abc123?x=10&y=20#node-5");

    saveAuthRedirect();

    expect(sessionStorage.getItem(AUTH_REDIRECT_KEY)).toBe(
      "/desk/abc123?x=10&y=20#node-5",
    );
  });

  it("saveAuthRedirect не перезаписывает редирект на публичных страницах и главной", () => {
    sessionStorage.setItem(AUTH_REDIRECT_KEY, "/desk/abc123");

    history.replaceState({}, "", "/welcome");
    saveAuthRedirect();
    expect(sessionStorage.getItem(AUTH_REDIRECT_KEY)).toBe("/desk/abc123");

    history.replaceState({}, "", "/register");
    saveAuthRedirect();
    expect(sessionStorage.getItem(AUTH_REDIRECT_KEY)).toBe("/desk/abc123");

    history.replaceState({}, "", "/");
    saveAuthRedirect();
    expect(sessionStorage.getItem(AUTH_REDIRECT_KEY)).toBe("/desk/abc123");
  });

  it("при auth:logout (expired) сохраняет текущую страницу и после auth:login возвращает на неё", () => {
    const navigateSpy = vi
      .spyOn(router, "navigate")
      .mockImplementation(() => {});

    history.replaceState({}, "", "/desk/work-42?zoom=1.5");

    window.dispatchEvent(
      new CustomEvent("auth:logout", { detail: { reason: "expired" } }),
    );

    expect(sessionStorage.getItem(AUTH_REDIRECT_KEY)).toBe(
      "/desk/work-42?zoom=1.5",
    );
    expect(navigateSpy).toHaveBeenCalledWith("/welcome");

    window.dispatchEvent(
      new CustomEvent("auth:login", {
        detail: { isNew: false, user: { isRegistered: true } },
      }),
    );

    expect(navigateSpy).toHaveBeenLastCalledWith("/desk/work-42?zoom=1.5");
    expect(sessionStorage.getItem(AUTH_REDIRECT_KEY)).toBeNull();
  });

  it("при ручном auth:logout (manual) очищает сохранённый редирект", () => {
    const navigateSpy = vi
      .spyOn(router, "navigate")
      .mockImplementation(() => {});

    sessionStorage.setItem(AUTH_REDIRECT_KEY, "/desk/old");
    history.replaceState({}, "", "/settings");

    window.dispatchEvent(
      new CustomEvent("auth:logout", { detail: { reason: "manual" } }),
    );

    expect(sessionStorage.getItem(AUTH_REDIRECT_KEY)).toBeNull();
    expect(navigateSpy).toHaveBeenCalledWith("/welcome");

    clearAuthRedirect();
  });
});
