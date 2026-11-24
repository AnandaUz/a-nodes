import { getToken, getUser, logout } from "@/services/auth.service";
import "@components/c-user-menu/c-user-menu";
import "@components/c-breadcrumbs";
import "@components/c-main-menu";
import "@/components/loading/loading";

export function renderHeader(): void {
  const header = document.querySelector("#header");
  if (!header) return;

  const isAuth = !!getToken();
  const user = getUser();
  const path = window.location.pathname;
  const isDeskPage = path === "/" || path.startsWith("/desk");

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
  header.querySelector("#logout-btn")?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    logout();
  });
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
