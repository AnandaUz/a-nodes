import { getUser } from "@/services/auth.service";
import "./c-user-menu.scss";
import Tools from "@/features/core/Tools";
import { escapeHtml } from "@/features/core/escapeHtml";
import { DisposableComponent } from "@/components/base/DisposableComponent";

const isHttpUrl = (url: string): boolean => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
};

class CUserMenu extends DisposableComponent {
  private isInitialized = false;

  disconnectedCallback() {
    super.disconnectedCallback();
    this.isInitialized = false;
  }

  connectedCallback() {
    if (this.isInitialized) return;
    this.isInitialized = true;

    const user = getUser();
    const content = this.innerHTML;

    const hasSafePicture = Boolean(user?.picture && isHttpUrl(user.picture));
    const str = `
<div class="avatar-wrap" id="avatarWrap" tabindex="0">
    <div class="avatar">
        ${
          hasSafePicture
            ? `<img class="header-avatar" src="${escapeHtml(user!.picture!)}" alt="${escapeHtml(user?.name || '')}" referrerpolicy="no-referrer" />`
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
      this.listen(avatar, "click", (e) => {
        Tools.stopEvent(e);
        wrap.classList.toggle("open");
      });

      if (dropdown) {
        this.listen(dropdown, "click", (e) => {
          const target = e.target as HTMLElement;
          if (target.closest("a")) {
            wrap.classList.remove("open");
          }
        });
      }

      const logoutBtn = this.querySelector("#logout-btn");
      if (logoutBtn) {
        this.listen(logoutBtn, "click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          wrap.classList.remove("open");
          import("@/services/auth.service").then(({ logout }) => logout());
        });
      }

      // клик в любом другом месте — закрывает меню
      this.listen(document, "click", (e) => {
        if (!wrap.contains(e.target as Node)) {
          wrap.classList.remove("open");
        }
      });

      // ESC тоже закрывает
      this.listen(document, "keydown", (e) => {
        if (e.key === "Escape") wrap.classList.remove("open");
      });
    }
  }
}

customElements.define("c-user-menu", CUserMenu);
