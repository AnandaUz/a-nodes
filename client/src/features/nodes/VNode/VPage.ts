import { router } from "@/router";
import { core } from "@/features/core/core";
import Tools from "@/features/core/Tools";
import VTextEdit from "@/features/nodes/VNode/VTextEdit";
import { breadcrumbsService } from "@/features/breadcrumbs/breadcrumbsService";

export class VPage extends VTextEdit {
  init() {
    super.init();

    const btnEl = this.body.querySelector(".btn-el") as HTMLElement;
    if (btnEl) {
      btnEl.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        Tools.stopEvent(e);
      });
      btnEl.addEventListener("touchstart", (e) => {
        e.stopPropagation();
      });

      const navigateToPage = (openInNewTab: boolean) => {
        const _id = this.node._id;
        let url = "";
        const essUrl = this.node.exData?.url?.trim();
        if (essUrl) {
          if (/^[a-f0-9]{24}$/i.test(essUrl)) {
            url = "/desk/" + essUrl;
          } else if (essUrl.startsWith("/") && !essUrl.startsWith("//")) {
            url = essUrl;
          } else {
            try {
              const parsed = new URL(essUrl);
              if (parsed.protocol === "http:" || parsed.protocol === "https:") {
                url = parsed.href;
              } else if (_id) {
                url = "/desk/" + _id;
              }
            } catch {
              if (_id) url = "/desk/" + _id;
            }
          }
        } else if (_id) {
          url = "/desk/" + _id;
        }

        if (!url) return;

        const isInternal = url.startsWith("/") && !url.startsWith("//");

        if (openInNewTab || !isInternal) {
          window.open(url, "_blank", "noopener,noreferrer");
        } else {
          const deskTargetId =
            essUrl && /^[a-f0-9]{24}$/i.test(essUrl) ? essUrl : _id;
          breadcrumbsService.pushItem({
            id: deskTargetId || _id || "",
            title: this.node.title || "Доска",
          });
          router.navigate(url);
        }
      };

      btnEl.addEventListener("click", (e) => {
        Tools.stopEvent(e);
        if (
          core.mode.isPinching ||
          Date.now() - core.mode.lastPinchEndTime < 300
        ) {
          return;
        }
        navigateToPage(false);
      });
    }
  }
  onSelectedDrop() {
  }
  bodyInit() {
    super.bodyInit();
    this.body.classList.add("v-n-page");
    this.body.innerHTML += `
      <div class="page-btns">
        <div class="btn-page-in btn btn-el" title="Войти в страницу"></div>
      </div>
    `;
  }
  render() {
    super.render();
  }
}
