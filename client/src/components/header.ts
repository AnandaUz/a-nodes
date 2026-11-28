import { getToken, getUser } from "@/services/auth.service";
import "@components/c-user-menu/c-user-menu";
import "@components/c-breadcrumbs";
import "@components/c-main-menu";
import "@/components/loading/loading";
import { syncStatus, type SyncStatus } from "@/features/core/syncStatus";
import { openQuarantineModal } from "@components/c-quarantine-modal";

let unsubHeaderSyncStatus: (() => void) | null = null;

function updateHeaderSyncBadge(header: Element, status: SyncStatus): void {
  const badge = header.querySelector(".sync-status-badge") as HTMLElement | null;
  if (badge) {
    badge.dataset.state = status.state;
    badge.dataset.pendingCount = String(status.pendingCount ?? 0);

    if (status.state === "offline") {
      badge.hidden = false;
      badge.textContent =
        status.pendingCount > 0 ? `Офлайн (${status.pendingCount})` : "Офлайн";
      badge.title =
        status.pendingCount > 0
          ? `Нет соединения. Несохранённых правок: ${status.pendingCount}`
          : "Нет соединения с сервером";
    } else if (status.state === "error") {
      badge.hidden = false;
      badge.textContent =
        status.pendingCount > 0 ? `Ошибка (${status.pendingCount})` : "Ошибка";
      badge.title = status.errorMessage || "Ошибка синхронизации";
    } else {
      badge.hidden = true;
      badge.textContent = "";
      badge.title = "";
    }
  }

  const qBadge = header.querySelector(".quarantine-badge") as HTMLElement | null;
  if (qBadge) {
    const qCount = status.quarantinedCount ?? 0;
    if (qCount > 0) {
      qBadge.hidden = false;
      qBadge.textContent = `Карантин (${qCount})`;
      qBadge.title = `Изолировано нод из-за ошибок сервера: ${qCount}. Нажмите для просмотра.`;
      qBadge.onclick = () => {
        openQuarantineModal();
      };
    } else {
      qBadge.hidden = true;
      qBadge.textContent = "";
      qBadge.onclick = null;
    }
  }
}

export function renderHeader(): void {
  const header = document.querySelector("#header");
  if (!header) return;

  const isAuth = !!getToken();
  const user = getUser();
  const path = window.location.pathname;
  const isDeskPage = path === "/" || path.startsWith("/desk");

  const existingNav = header.querySelector("nav");
  const prevAuth = header.getAttribute("data-auth");
  const prevDesk = header.getAttribute("data-desk");
  const authStr = String(isAuth);
  const deskStr = String(isDeskPage);

  if (existingNav && prevAuth === authStr && prevDesk === deskStr) {
    const links = header.querySelectorAll("a");
    links.forEach((link) => {
      if (link.getAttribute("href") === window.location.pathname) {
        link.classList.add("active");
      } else {
        link.classList.remove("active");
      }
    });
    return;
  }

  header.setAttribute("data-auth", authStr);
  header.setAttribute("data-desk", deskStr);

  header.innerHTML = `
    <nav>
      ${
        isAuth && isDeskPage
          ? `
      <div class="main-menu-bl">
        <c-main-menu></c-main-menu>
      </div>
      `
          : ""
      }
      
      ${
        isAuth
          ? `            
          <div class="right-bl">
            <span class="sync-status-badge" data-state="synced" hidden></span>
            <span class="quarantine-badge" hidden></span>
            <c-loading mini></c-loading>
            <c-user-menu>
              <a href="/">доска</a>
              ${user?.isAdmin ? `<a href="/admin">админка</a>` : ""}
              <a href="/settings" class="btn-settings"></a>
              <a href="/news">новости</a>
              
            </c-user-menu>
          </div>
        `
          : ""
      }
    </nav>
  `;
  unsubHeaderSyncStatus?.();
  unsubHeaderSyncStatus = isAuth
    ? syncStatus.subscribe((status) => updateHeaderSyncBadge(header, status))
    : null;
  // подсвечивает текущую страницу
  const links = header.querySelectorAll("a");
  links.forEach((link) => {
    if (link.getAttribute("href") === window.location.pathname) {
      link.classList.add("active");
    }
  });
}

if (typeof window !== "undefined") {
  window.addEventListener("auth:login", () => renderHeader());
  window.addEventListener("auth:logout", () => renderHeader());
}
