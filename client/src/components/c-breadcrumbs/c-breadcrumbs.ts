import htmlContent from "./c-breadcrumbs.html?raw";
import styleContent from "./c-breadcrumbs.scss?inline";
import { breadcrumbsService } from "@/features/breadcrumbs/breadcrumbsService";
import type { BreadcrumbItem } from "@/features/core/interfaces";
import { router } from "@/router";
import { getUser } from "@/services/auth.service";
import { escapeHtml } from "@/features/core/escapeHtml";
import { DisposableComponent } from "@/components/base/DisposableComponent";

const template = document.createElement("template");
template.innerHTML = `<style>${styleContent}</style>${htmlContent}`;

const SEPARATOR_SVG = `
  <span class="crumb-separator" aria-hidden="true">
    <svg width="5" height="9" viewBox="0 0 5 9" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M1 8L4 4.5L1 1" stroke="#ff8f20" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  </span>
`;

export class CBreadcrumbs extends DisposableComponent {
  private isInitialized = false;
  private listEl: HTMLElement | null = null;

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
  }

  private onRootClick = (e: Event): void => {
    this.handleClick(e as MouseEvent);
  };

  connectedCallback(): void {
    if (!this.isInitialized) {
      this.render();
      this.isInitialized = true;
    }

    const unsub = breadcrumbsService.subscribe((items) => {
      this.renderItems(items);
    });
    this.addDisposable(unsub);

    if (this.shadowRoot) {
      this.listen(this.shadowRoot as unknown as EventTarget, "click", this.onRootClick);
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
  }

  private render(): void {
    if (!this.shadowRoot) return;
    this.shadowRoot.replaceChildren(template.content.cloneNode(true));
    this.listEl = this.shadowRoot.querySelector(".breadcrumbs-list");
  }

  private handleClick = (e: MouseEvent): void => {
    const target = e.target as HTMLElement;
    const link = target.closest(".crumb-link") as HTMLElement | null;
    if (!link) return;

    e.preventDefault();
    const href = link.getAttribute("data-href");
    if (href) {
      router.navigate(href);
    }
  };

  private resolveHref(item: BreadcrumbItem): string {
    if (item.id === "root" || item.id === "/") return "/";
    if (item.id === "settings" || item.id === "admin" || item.id === "news") {
      return `/${item.id}`;
    }
    return `/desk/${item.id}`;
  }

  private isHomeItem(item: BreadcrumbItem): boolean {
    if (!item) return false;
    if (item.id === "root" || item.id === "/") return true;
    const user = getUser();
    if (user?.settings?.homeId && item.id === user.settings.homeId) return true;
    const cleanTitle = (item.title || "")
      .replace(/^[^\p{L}\p{N}]+/u, "")
      .trim()
      .toLowerCase();
    return (
      cleanTitle === "главная" ||
      cleanTitle === "главная страница" ||
      cleanTitle === "home"
    );
  }

  private renderItems(items: BreadcrumbItem[]): void {
    if (!this.listEl) return;

    if (!items || items.length <= 1) {
      this.listEl.innerHTML = "";
      this.toggleAttribute("hidden", true);
      this.style.display = "none";
      return;
    }

    const parentItems = items
      .slice(0, -1)
      .filter((item) => !this.isHomeItem(item));

    if (parentItems.length === 0) {
      this.listEl.innerHTML = "";
      this.toggleAttribute("hidden", true);
      this.style.display = "none";
      return;
    }

    this.toggleAttribute("hidden", false);
    this.style.display = "";

    const htmlParts: string[] = [];

    parentItems.forEach((item, index) => {
      const safeTitle = escapeHtml(item.title || "Без названия");
      const href = this.resolveHref(item);
      const safeHref = escapeHtml(href);
      htmlParts.push(`
        <span class="crumb-item">
          ${index > 0 ? SEPARATOR_SVG : ""}
          <a class="crumb-link" href="${safeHref}" data-href="${safeHref}" title="${safeTitle}">${safeTitle}</a>
        </span>
      `);
    });

    this.listEl.innerHTML = htmlParts.join("");
  }
}
