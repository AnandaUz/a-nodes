import { router } from "@/router";
import { core } from "@/features/core/core";
import Tools from "@/features/core/Tools";
import VTextEdit from "@/features/nodes/VNode/VTextEdit";
import { breadcrumbsService } from "@/features/breadcrumbs/breadcrumbsService";
import { getUser } from "@/services/auth.service";

export class VPage extends VTextEdit {
  ensureFrameBtn() {
    if (this.body.querySelector(".el-frame-btn")) return;
    const frameBlock = document.createElement("div");
    frameBlock.classList.add("el-frame-btn");
    frameBlock.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      Tools.stopEvent(e);
    });
    this.body.appendChild(frameBlock);

    const btnAdd = document.createElement("div");
    btnAdd.classList.add("btn", "ico", "ico-plus");
    btnAdd.title = "Add Frame";
    frameBlock.appendChild(btnAdd);

    btnAdd.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      Tools.stopEvent(e);
      (this.node as any)?.frame?.addFrame?.();
    });
  }

  override turnOn_frameMode() {
    if (this.isFrameMode) return;
    this.isFrameMode = true;
    this.body.classList.add("frame");
    this.ensureFrameBtn();
    this.renderSVG();
  }

  override turnOff_frameMode() {
    if (!this.isFrameMode) return;
    this.isFrameMode = false;
    this.body.classList.remove("frame");
    this.body.querySelector(".el-frame-btn")?.remove();
    if (this.elFrameBg) {
      this.elFrameBg.remove();
      this.elFrameBg = null;
    }
    this.renderSVG();
  }

  init() {
    super.init();
    if (this.isFrameMode) {
      this.ensureFrameBtn();
    }

    const btnEl = this.body.querySelector(".btn-el") as HTMLElement;
    if (btnEl) {
      btnEl.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 && e.button !== 1) return;
        Tools.stopEvent(e);
      });
      btnEl.addEventListener("mousedown", (e) => {
        if (e.button === 1) {
          Tools.stopEvent(e);
        }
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
          const a = document.createElement("a");
          a.href = url;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          document.body.appendChild(a);
          a.click();
          a.remove();
        } else {
          const deskTargetId =
            essUrl && /^[a-f0-9]{24}$/i.test(essUrl) ? essUrl : _id;
          const user = getUser();
          const isCurrentDeskHome =
            core.mode.deskId === "root" ||
            Boolean(
              user?.settings?.homeId && core.mode.deskId === user.settings.homeId,
            );

          if (isCurrentDeskHome) {
            breadcrumbsService.setItems([
              {
                id: deskTargetId || _id || "",
                title: this.node.title || "Доска",
              },
            ]);
          } else {
            breadcrumbsService.pushItem({
              id: deskTargetId || _id || "",
              title: this.node.title || "Доска",
            });
          }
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
        navigateToPage(e.ctrlKey || e.metaKey);
      });

      btnEl.addEventListener("auxclick", (e) => {
        if (e.button === 1) {
          Tools.stopEvent(e);
          if (
            core.mode.isPinching ||
            Date.now() - core.mode.lastPinchEndTime < 300
          ) {
            return;
          }
          navigateToPage(true);
        }
      });
    }
  }
  onSelectedDrop() {}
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
    if (this.isFrameMode) {
      this.ensureFrameBtn();
    }
  }
}
