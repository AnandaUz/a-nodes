import { STORAGE_KEYS, LEGACY_STORAGE_KEYS } from "../../services/storage";
import { Viewport } from "./desk.viewport";
import "./desk.scss";
import "@components/c-nodes-menu/c-nodes-menu";
import "@components/c-node-context-menu";
import "@components/c-mobi-submenu/c-mobi-submenu";
import "@components/c-breadcrumbs";

import html from "./desk.html?raw";
import { EVENTS } from "../core/store";
import { core } from "../core/core";
import { DeskSVG } from "./DeskSVG/DeskSVG";
import type { Ge_Path } from "./DeskSVG/Ge_Path";
import { FrameLinkDrag } from "./FrameLinkDrag";
import { PlanGridLayer } from "./PlanGridLayer";
import type { LNode_TextEdit } from "../nodes/LNode/LNode_TextEdit";

export class Desk {
  nodesEl!: HTMLElement;
  private nodesElData: {
    parent: HTMLElement;
    nextSibling: HTMLElement;
  } | null = null;

  private sceneEl!: HTMLElement;
  private h1El!: HTMLHeadingElement;
  private planModeBtnEl: HTMLButtonElement | null = null;
  viewport!: Viewport;
  svgLayer!: DeskSVG;
  planGrid: PlanGridLayer | null = null;
  pointer = { x: 0, y: 0 };
  linkDrag = new FrameLinkDrag();
  selectedPath: Ge_Path | null = null;
  private faviconCanvas = document.createElement("canvas");

  private abortController = new AbortController();

  constructor() {
    window.addEventListener(
      "pointermove",
      (e) => {
        this.pointer.x = e.clientX;
        this.pointer.y = e.clientY;
      },
      { signal: this.abortController.signal },
    );

    // удаление выделенной связи фреймов (capture — раньше других хоткеев)
    window.addEventListener(
      "keydown",
      (e) => {
        if (!this.selectedPath) return;
        const t = document.activeElement as HTMLElement | null;
        if (
          t &&
          (t.tagName === "INPUT" ||
            t.tagName === "TEXTAREA" ||
            t.isContentEditable)
        )
          return;
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.code === "KeyX" || e.code === "Delete") {
          const link = this.selectedPath.link as
            | { child: LNode_TextEdit; parent: LNode_TextEdit }
            | undefined;
          this.selectedPath = null;
          if (link) link.child.frame.unlinkFromParent(link.parent);
          e.preventDefault();
          e.stopImmediatePropagation();
        }
      },
      { capture: true, signal: this.abortController.signal },
    );
    // клик по пустому месту снимает выделение связи
    window.addEventListener(
      "pointerdown",
      (e) => {
        if (e.button !== 0) return;
        this.selectPath(null);
      },
      { capture: true, signal: this.abortController.signal },
    );

    core.store.on(EVENTS.NodeManager.reInitAlnodes, () => {
      this.updateTitle();
    });
    core.store.on(EVENTS.mode.changed, ({ key, value }) => {
      if (key === "planMode") {
        this.syncPlanModeButton(Boolean(value));
      }
    });
  }

  private syncPlanModeButton(isActive: boolean) {
    if (!this.planModeBtnEl) return;
    this.planModeBtnEl.classList.toggle("is-active", isActive);
    this.planModeBtnEl.setAttribute("aria-pressed", String(isActive));
  }
  updateTitle() {
    const title = core.nodeManager.pageNode?.title || "a-nodes";
    if (this.h1El) this.h1El.textContent = title;

    const [firstSegment] = new Intl.Segmenter(undefined, {
      granularity: "grapheme",
    }).segment(title);
    const firstGrapheme = firstSegment?.segment || "";
    const hasEmoji = /^\p{Extended_Pictographic}/u.test(firstGrapheme);
    const titleWithoutEmoji = hasEmoji
      ? title.slice(firstGrapheme.length).trimStart()
      : title;

    document.title = titleWithoutEmoji || title;

    this.setEmojiFavicon(hasEmoji ? firstGrapheme : "🔥");
  }
  selectPath(p: Ge_Path | null) {
    if (this.selectedPath === p) return;
    this.selectedPath?.unselect();
    this.selectedPath = p;
    p?.select();
  }
  /** выключает из ДОМ елемент в котором все ноды (чтобы прорисовывать за раз) */
  disconnectNodesEl() {
    const nodesEl = this.nodesEl;
    const parent = nodesEl.parentNode as HTMLElement;
    const nextSibling = nodesEl.nextSibling as HTMLElement;
    parent.removeChild(nodesEl); // отсоединили

    this.nodesElData = {
      parent,
      nextSibling,
    };
  }
  /** включает в ДОМ елемент в котором все ноды */
  connectNodesEl() {
    if (!this.nodesElData) return;
    this.nodesElData.parent.insertBefore(
      this.nodesEl,
      this.nodesElData.nextSibling,
    ); // вернули — один reflow
  }

  mount(container: HTMLElement) {
    container.innerHTML = html;
    this.h1El = container.querySelector("h1")!;
    this.planModeBtnEl = container.querySelector<HTMLButtonElement>(".plan-mode-btn");
    if (this.planModeBtnEl) {
      this.syncPlanModeButton(core.mode.planMode);
      this.planModeBtnEl.addEventListener(
        "click",
        (e) => {
          e.stopPropagation();
          core.togglePlanMode();
        },
        { signal: this.abortController.signal },
      );
    }

    const viewportEl = container.querySelector<HTMLElement>(".desk-viewport")!;
    // const svgLayerEl = container.querySelector<HTMLElement>('.desk-svg-layer')!;
    this.sceneEl = container.querySelector<HTMLElement>(".desk-scene")!;
    this.nodesEl = container.querySelector<HTMLElement>(".desk-nodes")!;
    const planGridEl = container.querySelector<HTMLElement>(".desk-plan-grid");
    const planLabelsEl = container.querySelector<HTMLElement>(".desk-plan-labels");
    if (planGridEl && planLabelsEl) {
      this.planGrid = new PlanGridLayer(planGridEl, planLabelsEl, this.sceneEl);
    }
    this.viewport = new Viewport(viewportEl, this.sceneEl);
    this.planGrid?.update(this.viewport.state, core.mode.planMode);

    const svgLayerEl = container.querySelector<HTMLElement>(".desk-svg-layer")!;
    this.svgLayer = new DeskSVG(svgLayerEl);
    this.initHint(container);
  }

  private initHint(container: HTMLElement) {
    if (
      localStorage.getItem(STORAGE_KEYS.HINT_SEEN) ||
      localStorage.getItem(LEGACY_STORAGE_KEYS.HINT_SEEN)
    ) {
      return;
    }

    const hintEl = document.createElement("div");
    hintEl.className = "desk-hint-popup";
    hintEl.innerHTML = `
      <div class="desk-hint-popup__header">
        <div class="desk-hint-popup__title">
          <span class="desk-hint-popup__icon">🧭</span>
          <span>Навигация по документу</span>
        </div>
        <button class="desk-hint-popup__close" aria-label="Закрыть">✕</button>
      </div>
      <div class="desk-hint-popup__body desk-hint-popup__desktop">
        <div class="desk-hint-popup__item">
          <span class="desk-hint-popup__item-icon">🖐️</span>
          <span><b>Перемещение:</b> зажмите <kbd>Пробел</kbd> + ЛКМ или среднюю кнопку мыши</span>
        </div>
        <div class="desk-hint-popup__item">
          <span class="desk-hint-popup__item-icon">🔍</span>
          <span><b>Масштаб:</b> вращайте колёсико мыши</span>
        </div>
        <div class="desk-hint-popup__item">
          <span class="desk-hint-popup__item-icon">🔗</span>
          <span><b>Переход в документ:</b> кликните значок 🔗 на узле</span>
        </div>
      </div>
      <div class="desk-hint-popup__body desk-hint-popup__mobile">
        <div class="desk-hint-popup__item">
          <span class="desk-hint-popup__item-icon">👆</span>
          <span><b>Перемещение:</b> свайп одним пальцем по холсту</span>
        </div>
        <div class="desk-hint-popup__item">
          <span class="desk-hint-popup__item-icon">🤏</span>
          <span><b>Масштаб:</b> щипок двумя пальцами</span>
        </div>
        <div class="desk-hint-popup__item">
          <span class="desk-hint-popup__item-icon">🔗</span>
          <span><b>Переход в документ:</b> нажмите значок 🔗 на узле</span>
        </div>
      </div>
      <div class="desk-hint-popup__footer">
        <button class="desk-hint-popup__btn">Понятно</button>
      </div>
    `;

    const close = () => {
      localStorage.setItem(STORAGE_KEYS.HINT_SEEN, "true");
      try {
        localStorage.removeItem(LEGACY_STORAGE_KEYS.HINT_SEEN);
      } catch {}
      hintEl.classList.add("desk-hint-popup--hide");
      setTimeout(() => hintEl.remove(), 250);
    };

    hintEl.querySelector(".desk-hint-popup__close")?.addEventListener("click", close);
    hintEl.querySelector(".desk-hint-popup__btn")?.addEventListener("click", close);

    container.appendChild(hintEl);
  }

  unmount() {
    this.abortController.abort();
    this.linkDrag?.destroy();
    this.planGrid?.destroy();
    this.planGrid = null;
    this.svgLayer.destroy();
    this.viewport?.destroy();
  }
  setEmojiFavicon(emoji: string) {
    const w = 64;
    this.faviconCanvas.width = w;
    this.faviconCanvas.height = w;

    const ctx = this.faviconCanvas.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, w, w);
    ctx.font = "54px Apple Color Emoji, Segoe UI Emoji, serif";
    ctx.fillText(emoji, 0, 52);

    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (link) link.href = this.faviconCanvas.toDataURL();
  }
}
