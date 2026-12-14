import { DisposableComponent } from "@components/base/DisposableComponent";
import { core } from "@features/core/core";
import { EVENTS } from "@features/core/store";
import htmlContent from "./c-left-menu.html?raw";
import styleContent from "./c-left-menu.scss?inline";

const template = document.createElement("template");
template.innerHTML = `<style>${styleContent}</style>${htmlContent}`;

/** Левое фиксированное меню инструментов рабочей области (`!левоеМеню`). */
export class CLeftMenu extends DisposableComponent {
  private isInitialized = false;
  private planModeBtnEl: HTMLButtonElement | null = null;

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
  }

  connectedCallback(): void {
    if (!this.isInitialized) {
      this.render();
      this.isInitialized = true;
    }

    if (this.planModeBtnEl) {
      this.syncPlanModeButton(core.mode.planMode);
      this.listen(this.planModeBtnEl, "click", (e: MouseEvent) => {
        e.stopPropagation();
        core.togglePlanMode();
      });
    }

    this.onStore(EVENTS.mode.changed, ({ key, value }) => {
      if (key === "planMode") {
        this.syncPlanModeButton(Boolean(value));
      }
    });
  }

  private render(): void {
    if (!this.shadowRoot) return;
    this.shadowRoot.replaceChildren(template.content.cloneNode(true));
    this.planModeBtnEl =
      this.shadowRoot.querySelector<HTMLButtonElement>(".plan-mode-btn");
  }

  private syncPlanModeButton(isActive: boolean): void {
    if (!this.planModeBtnEl) return;
    this.planModeBtnEl.classList.toggle("is-active", isActive);
    this.planModeBtnEl.setAttribute("aria-pressed", String(isActive));
  }
}
