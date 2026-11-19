import { getUser } from "@/services/auth.service";
import "./c-user-menu.scss";
import Tools from "@/features/core/Tools";
import { escapeHtml } from "@/features/core/escapeHtml";
class CUserMenu extends HTMLElement {
  private isInitialized = false;
  private abortController: AbortController | null = null;

  disconnectedCallback() {
    this.abortController?.abort();
    this.abortController = null;
    this.isInitialized = false;
  }

  connectedCallback() {
    if (this.isInitialized) return;
    this.isInitialized = true;
    this.abortController = new AbortController();
    const signal = this.abortController.signal;

    const user = getUser();
    const content = this.innerHTML;

    const str = `
<div class="avatar-wrap" id="avatarWrap" tabindex="0">
    <div class="avatar">
        ${
          user?.picture
            ? `<img class="header-avatar" src="${escapeHtml(user.picture)}" alt="${escapeHtml(user.name)}" referrerpolicy="no-referrer" />`
            : `${user?.name ? escapeHtml(user.name.charAt(0).toUpperCase()) : ""}`
        }
    </div>
    <div class="dropdown">
      ${content}
      <div class="dropdown-divider"></div>
      <a id="logout-btn" href="#">выйти</a>
    </div>
  </div>
    `;

    this.innerHTML = str;

    const wrap = this.querySelector(".avatar-wrap") as HTMLElement | null;
    const avatar = this.querySelector(".avatar") as HTMLElement | null;
    const dropdown = this.querySelector(".dropdown") as HTMLElement | null;

    if (wrap && avatar) {
      // клик строго на аватарке — переключает меню
      avatar.addEventListener("click", function (e) {
        Tools.stopEvent(e);
        wrap.classList.toggle("open");
      });

      dropdown?.addEventListener("click", function (e) {
        const target = e.target as HTMLElement;
        if (target.closest("a")) {
          wrap.classList.remove("open");
        }
      });

      const logoutBtn = this.querySelector("#logout-btn");
      logoutBtn?.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        wrap.classList.remove("open");
        import("@/services/auth.service").then(({ logout }) => logout());
      });

      // клик в любом другом месте — закрывает меню
      document.addEventListener(
        "click",
        function (e) {
          if (!wrap.contains(e.target as Node)) {
            wrap.classList.remove("open");
          }
        },
        { signal },
      );

      // ESC тоже закрывает
      document.addEventListener(
        "keydown",
        function (e) {
          if (e.key === "Escape") wrap.classList.remove("open");
        },
        { signal },
      );
    }
  }
}

customElements.define("c-user-menu", CUserMenu);
