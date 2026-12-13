import styleContent from "./c-trash-modal.scss?inline";
import api, { type TrashNodeItem } from "@/features/core/api";
import { core } from "@/features/core/core";
import { getNodeDescriptor, NODE_TYPES } from "@/features/nodes/node-registry";
import {
  putNodeInTrash,
  restoreNodeFromTrash,
} from "@/features/nodes/nodeTrashManager";
import type { LNode } from "@/features/nodes/LNode/LNode";

const DATE_FORMATTER = new Intl.DateTimeFormat("ru-RU", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

function formatTrashDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return DATE_FORMATTER.format(date);
}

function getTypeLabel(type: number): string {
  if (type === NODE_TYPES.TEXT_EDIT.id) return "Текст";
  if (type === NODE_TYPES.TEXT_EDIT_CLONE.id) return "Клон";
  if (type === NODE_TYPES.PAGE.id) return "Страница";
  if (type === NODE_TYPES.REROUTE.id) return "Точка связи";
  return getNodeDescriptor(type)?.label || `Тип ${type}`;
}

function formatNodePreviewText(raw: string): string {
  const plain = raw.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  if (!plain) return "(пустая нода)";
  return plain.length > 160 ? `${plain.slice(0, 160)}…` : plain;
}

export class CTrashModal extends HTMLElement {
  private isRendered = false;
  private items: TrashNodeItem[] = [];
  private searchQuery = "";
  private isLoading = false;
  private errorMessage: string | null = null;
  private listEl: HTMLElement | null = null;
  private countEl: HTMLElement | null = null;
  private clearAllBtn: HTMLButtonElement | null = null;
  private searchInput: HTMLInputElement | null = null;

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
  }

  connectedCallback(): void {
    if (!this.isRendered) {
      this.render();
      this.isRendered = true;
    }
    window.addEventListener("keydown", this.onKeyDown);
  }

  disconnectedCallback(): void {
    window.removeEventListener("keydown", this.onKeyDown);
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && this.hasAttribute("open")) {
      this.close();
    }
  };

  open(): void {
    this.setAttribute("open", "");
    this.searchQuery = "";
    if (this.searchInput) {
      this.searchInput.value = "";
    }
    void this.loadItems();
  }

  close(): void {
    this.removeAttribute("open");
  }

  private render(): void {
    if (!this.shadowRoot) return;
    this.shadowRoot.innerHTML = "";

    const style = document.createElement("style");
    style.textContent = styleContent;
    this.shadowRoot.appendChild(style);

    const dialog = document.createElement("div");
    dialog.className = "trash-dialog";

    const header = document.createElement("div");
    header.className = "trash-header";
    const h3 = document.createElement("h3");
    h3.textContent = "Корзина";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "btn-close";
    closeBtn.textContent = "✕";
    closeBtn.title = "Закрыть";
    closeBtn.addEventListener("click", () => this.close());
    header.appendChild(h3);
    header.appendChild(closeBtn);
    dialog.appendChild(header);

    const toolbar = document.createElement("div");
    toolbar.className = "trash-toolbar";
    const searchInput = document.createElement("input");
    searchInput.type = "search";
    searchInput.className = "trash-search";
    searchInput.placeholder = "Поиск по тексту или странице...";
    searchInput.addEventListener("input", () => {
      this.searchQuery = searchInput.value.trim().toLowerCase();
      this.renderList();
    });
    this.searchInput = searchInput;
    toolbar.appendChild(searchInput);
    dialog.appendChild(toolbar);

    const list = document.createElement("div");
    list.className = "trash-list";
    this.listEl = list;
    dialog.appendChild(list);

    const footer = document.createElement("div");
    footer.className = "trash-footer";

    const countEl = document.createElement("span");
    countEl.className = "trash-count";
    this.countEl = countEl;

    const clearAllBtn = document.createElement("button");
    clearAllBtn.type = "button";
    clearAllBtn.className = "btn-trash btn-delete";
    clearAllBtn.textContent = "Очистить корзину";
    clearAllBtn.addEventListener("click", () => {
      void this.handleClearAll();
    });
    this.clearAllBtn = clearAllBtn;

    footer.appendChild(countEl);
    footer.appendChild(clearAllBtn);
    dialog.appendChild(footer);

    this.shadowRoot.appendChild(dialog);
    this.addEventListener("click", (e) => {
      if (e.target === this) {
        this.close();
      }
    });
  }

  private async loadItems(): Promise<void> {
    this.isLoading = true;
    this.errorMessage = null;
    this.renderList();
    try {
      this.items = await api.getTrashNodes();
    } catch (err) {
      console.error("[TrashModal] Ошибка загрузки корзины:", err);
      this.errorMessage = "Не удалось загрузить корзину.";
    } finally {
      this.isLoading = false;
      this.renderList();
    }
  }

  private renderList(): void {
    if (!this.listEl) return;
    this.listEl.innerHTML = "";

    const filtered = this.searchQuery
      ? this.items.filter((item) => {
          const text = item.t.toLowerCase();
          const page = item.pageTitle.toLowerCase();
          return (
            text.includes(this.searchQuery) || page.includes(this.searchQuery)
          );
        })
      : this.items;

    if (this.countEl) {
      this.countEl.textContent = `В корзине: ${this.items.length}`;
    }
    if (this.clearAllBtn) {
      this.clearAllBtn.disabled = this.isLoading || this.items.length === 0;
    }

    if (this.isLoading) {
      const loading = document.createElement("div");
      loading.className = "trash-empty";
      loading.textContent = "Загрузка...";
      this.listEl.appendChild(loading);
      return;
    }

    if (this.errorMessage) {
      const errEl = document.createElement("div");
      errEl.className = "trash-error";
      errEl.textContent = this.errorMessage;
      this.listEl.appendChild(errEl);
      return;
    }

    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "trash-empty";
      empty.textContent = this.searchQuery
        ? "Ничего не найдено."
        : "Корзина пуста.";
      this.listEl.appendChild(empty);
      return;
    }

    for (const item of filtered) {
      const row = document.createElement("div");
      row.className = "trash-item";

      const info = document.createElement("div");
      info.className = "trash-item-info";

      const meta = document.createElement("div");
      meta.className = "trash-item-meta";

      const pageSpan = document.createElement("span");
      pageSpan.className = "trash-item-page";
      pageSpan.textContent = item.pageTitle;
      pageSpan.title = `Страница: ${item.pageTitle}`;

      const typeSpan = document.createElement("span");
      typeSpan.className = "trash-item-type";
      typeSpan.textContent = getTypeLabel(item.T);

      const dateSpan = document.createElement("span");
      dateSpan.textContent = formatTrashDate(item.lU);

      meta.appendChild(pageSpan);
      meta.appendChild(typeSpan);
      meta.appendChild(dateSpan);

      const titleEl = document.createElement("div");
      titleEl.className = "trash-item-title";
      titleEl.textContent = formatNodePreviewText(item.t);

      info.appendChild(meta);
      info.appendChild(titleEl);

      const actions = document.createElement("div");
      actions.className = "trash-item-actions";

      const restoreBtn = document.createElement("button");
      restoreBtn.type = "button";
      restoreBtn.className = "btn-trash btn-restore";
      restoreBtn.textContent = "Восстановить";

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "btn-trash btn-delete";
      deleteBtn.textContent = "Удалить";

      restoreBtn.addEventListener("click", () => {
        void this.handleRestore(item, restoreBtn, deleteBtn);
      });

      deleteBtn.addEventListener("click", () => {
        void this.handlePurge(item, restoreBtn, deleteBtn);
      });

      actions.appendChild(restoreBtn);
      actions.appendChild(deleteBtn);

      row.appendChild(info);
      row.appendChild(actions);
      this.listEl.appendChild(row);
    }
  }

  private async handleRestore(
    item: TrashNodeItem,
    restoreBtn: HTMLButtonElement,
    deleteBtn: HTMLButtonElement,
  ): Promise<void> {
    restoreBtn.disabled = true;
    deleteBtn.disabled = true;
    try {
      const res = await api.restoreTrashNode(item._id);
      const restoredSet = new Set(res.restoredIds);
      this.items = this.items.filter((i) => !restoredSet.has(i._id));
      this.renderList();

      const currentDeskId = core.serverPersistence?.deskId || "root";
      const affectsCurrentDesk =
        res.deskId === currentDeskId ||
        res.affectedPageIds.includes(currentDeskId);

      if (affectsCurrentDesk && core.serverPersistence) {
        await core.serverPersistence.refreshDelta(res.serverTime);
        this.pushRestoreHistory(res.restoredIds);
      }
    } catch (err) {
      console.error("[TrashModal] Ошибка восстановления:", err);
      restoreBtn.disabled = false;
      deleteBtn.disabled = false;
    }
  }

  private pushRestoreHistory(restoredIds: string[]): void {
    const manager = core.nodeManager;
    if (!manager || restoredIds.length === 0) return;

    const idSet = new Set(restoredIds);
    const restoredNodes: LNode[] = [];
    manager.nodes.forEach((node) => {
      if (node._id && idSet.has(node._id)) {
        restoredNodes.push(node);
      }
    });

    if (restoredNodes.length === 0) return;

    core.history.push({
      execute: () => {
        for (const node of restoredNodes) {
          if (node.inTrash) {
            restoreNodeFromTrash(manager, node, false);
          }
        }
      },
      undo: () => {
        for (const node of restoredNodes) {
          if (!node.inTrash) {
            putNodeInTrash(manager, node, false);
          }
        }
      },
    });
  }

  private async handlePurge(
    item: TrashNodeItem,
    restoreBtn: HTMLButtonElement,
    deleteBtn: HTMLButtonElement,
  ): Promise<void> {
    restoreBtn.disabled = true;
    deleteBtn.disabled = true;
    try {
      await api.purgeTrashNode(item._id);
      this.items = this.items.filter((i) => i._id !== item._id);
      this.renderList();
    } catch (err) {
      console.error("[TrashModal] Ошибка удаления ноды:", err);
      restoreBtn.disabled = false;
      deleteBtn.disabled = false;
    }
  }

  private async handleClearAll(): Promise<void> {
    if (this.items.length === 0) return;
    const confirmed = window.confirm(
      `Удалить все ноды (${this.items.length}) из корзины навсегда? Это действие нельзя отменить.`,
    );
    if (!confirmed) return;

    if (this.clearAllBtn) this.clearAllBtn.disabled = true;
    try {
      await api.clearAllTrash();
      this.items = [];
      this.renderList();
    } catch (err) {
      console.error("[TrashModal] Ошибка очистки корзины:", err);
      if (this.clearAllBtn) this.clearAllBtn.disabled = false;
    }
  }
}

if (
  typeof customElements !== "undefined" &&
  !customElements.get("c-trash-modal")
) {
  customElements.define("c-trash-modal", CTrashModal);
}

export function openTrashModal(): void {
  let modal = document.querySelector("c-trash-modal") as CTrashModal | null;
  if (!modal) {
    modal = document.createElement("c-trash-modal") as CTrashModal;
    document.body.appendChild(modal);
  }
  modal.open();
}
