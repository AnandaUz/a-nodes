import type { Page, PageParams, RouteConfig } from "./types";

export class Router {
  currentPageUnmount?: (() => void) | undefined;
  private pageCache = new Map<string, Page>();
  private routes!: RouteConfig[];
  private notFoundRoute!: RouteConfig;
  private renderId = 0;

  async init(routes: RouteConfig[], notFoundRoute: RouteConfig) {
    this.routes = routes;
    this.notFoundRoute = notFoundRoute;

    window.addEventListener("popstate", () => this.render());

    document.addEventListener("click", (e) => {
      if (e.defaultPrevented || e.button !== 0) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;

      const a = (e.target as HTMLElement).closest("a");
      if (!a || !a.href) return;
      if (a.target && a.target !== "" && a.target !== "_self") return;
      if (a.hasAttribute("download")) return;

      const url = new URL(a.href);
      if (url.origin !== location.origin) return;

      e.preventDefault();
      this.navigate(url.pathname + url.search + url.hash);
    });

    await this.render();
  }

  private matchRoute(path: string): { route: RouteConfig; params: PageParams } {
    const exact = this.routes.find((r) => r.path === path);
    if (exact) return { route: exact, params: {} };

    for (const route of this.routes) {
      const paramNames: string[] = [];
      const regexStr = route.path.replace(/:([^/]+)/g, (_, name) => {
        paramNames.push(name);
        return "([^/]+)";
      });

      const match = path.match(new RegExp(`^${regexStr}$`));
      if (match) {
        const params: PageParams = {};
        paramNames.forEach((name, i) => {
          params[name] = match[i + 1]!;
        });
        return { route, params };
      }
    }

    return { route: this.notFoundRoute, params: {} };
  }

  private async loadPage(route: RouteConfig): Promise<Page> {
    const cached = this.pageCache.get(route.path);
    if (cached) return cached;

    const page = await route.load();
    this.pageCache.set(route.path, page);
    return page;
  }

  private resolveTitle(
    route: RouteConfig,
    params: PageParams,
    fallback?: string,
  ): string {
    if (typeof route.title === "function") return route.title(params);
    return route.title ?? fallback ?? "";
  }

  // showLoader(): void {}

  // hideLoader(): void {}

  navigate(path: string): void {
    history.pushState({}, "", path);
    this.render();
  }
  checkRedirect(path: string): string {
    return path;
  }

  async render(): Promise<void> {
    const unmount = this.currentPageUnmount;
    this.currentPageUnmount = undefined;
    unmount?.();

    const currentRenderId = ++this.renderId;

    let path = window.location.pathname;
    path = this.checkRedirect(path);

    const { route, params } = this.matchRoute(path);
    const main = document.querySelector("main");

    try {
      const page = await this.loadPage(route);

      if (currentRenderId !== this.renderId) return;

      if (!main) throw new Error("Элемент main не найден в DOM");

      const { html, title, init, unmount: newUnmount } = page(params);
      main.innerHTML = html;
      document.title = this.resolveTitle(route, params, title);
      init?.();
      this.currentPageUnmount = newUnmount;
    } catch (e) {
      console.error("Ошибка роутера:", e);
    }
  }
}
