import "./c-quarantine-modal.scss";
import {
  getQuarantinedNodes,
  clearQuarantinedNodes,
  removeQuarantinedNode,
} from "@/services/storage/deskSnapshotStore";
import { core } from "@/features/core/core";

export class CQuarantineModal extends HTMLElement {
  private boundOnQuarantineUpdated = () => this.renderList();
  private listEl: HTMLElement | null = null;

  connectedCallback(): void {
    window.addEventListener("quarantine:updated", this.boundOnQuarantineUpdated);
    this.render();
  }

  disconnectedCallback(): void {
    window.removeEventListener("quarantine:updated", this.boundOnQuarantineUpdated);
  }

  private get deskId(): string {
    return core.serverPersistence?.deskId || "root";
  }

  open(): void {
    this.setAttribute("open", "");
    this.renderList();
  }

  close(): void {
    this.removeAttribute("open");
  }

  private render(): void {
    this.innerHTML = "";
    const dialog = document.createElement("div");
    dialog.className = "quarantine-dialog";

    const header = document.createElement("div");
    header.className = "quarantine-header";
    const h3 = document.createElement("h3");
    h3.textContent = "Карантин несохранённых нод";
    const closeBtn = document.createElement("button");
    closeBtn.className = "btn-close";
    closeBtn.textContent = "✕";
    closeBtn.title = "Закрыть";
    closeBtn.onclick = () => this.close();
    header.appendChild(h3);
    header.appendChild(closeBtn);
    dialog.appendChild(header);

    const list = document.createElement("div");
    list.className = "quarantine-list";
    this.listEl = list;
    dialog.appendChild(list);

    const footer = document.createElement("div");
    footer.className = "quarantine-footer";

    const retryAllBtn = document.createElement("button");
    retryAllBtn.className = "btn-q btn-primary";
    retryAllBtn.textContent = "Повторить все";
    retryAllBtn.onclick = () => {
      core.serverPersistence?.retryQuarantinedNodes();
      this.close();
    };

    const clearAllBtn = document.createElement("button");
    clearAllBtn.className = "btn-q btn-danger";
    clearAllBtn.textContent = "Очистить карантин";
    clearAllBtn.onclick = () => {
      clearQuarantinedNodes(this.deskId);
      this.renderList();
    };

    footer.appendChild(retryAllBtn);
    footer.appendChild(clearAllBtn);
    dialog.appendChild(footer);

    this.appendChild(dialog);
    this.addEventListener("click", (e) => {
      if (e.target === this) this.close();
    });
  }

  renderList(): void {
    if (!this.listEl) return;
    this.listEl.innerHTML = "";

    const items = getQuarantinedNodes(this.deskId);
    if (items.length === 0) {
      const empty = document.createElement("div");
      empty.textContent = "В карантине нет нод.";
      empty.style.opacity = "0.6";
      empty.style.textAlign = "center";
      empty.style.padding = "24px 0";
      this.listEl.appendChild(empty);
      return;
    }

    for (const item of items) {
      const itemEl = document.createElement("div");
      itemEl.className = "quarantine-item";

      const meta = document.createElement("div");
      meta.className = "item-meta";
      const idSpan = document.createElement("span");
      idSpan.textContent = `ID: ${item.node?._id || item.node?.s || ""}`;
      const timeSpan = document.createElement("span");
      timeSpan.textContent = new Date(item.quarantinedAt).toLocaleTimeString();
      meta.appendChild(idSpan);
      meta.appendChild(timeSpan);
      itemEl.appendChild(meta);

      const title = document.createElement("div");
      title.className = "item-title";
      title.textContent = item.node?.t || "(без названия)";
      itemEl.appendChild(title);

      const error = document.createElement("div");
      error.className = "item-error";
      error.textContent = item.error;
      itemEl.appendChild(error);

      const actions = document.createElement("div");
      actions.className = "item-actions";

      const copyBtn = document.createElement("button");
      copyBtn.className = "btn-q";
      copyBtn.textContent = "Скопировать JSON";
      copyBtn.onclick = () => {
        if (typeof navigator !== "undefined" && navigator.clipboard) {
          void navigator.clipboard.writeText(JSON.stringify(item.node, null, 2));
        }
      };

      const delBtn = document.createElement("button");
      delBtn.className = "btn-q btn-danger";
      delBtn.textContent = "Удалить запись";
      delBtn.onclick = () => {
        if (item.node?._id) {
          removeQuarantinedNode(this.deskId, item.node._id);
        }
        this.renderList();
      };

      actions.appendChild(copyBtn);
      actions.appendChild(delBtn);
      itemEl.appendChild(actions);

      this.listEl.appendChild(itemEl);
    }
  }
}

if (typeof customElements !== "undefined" && !customElements.get("c-quarantine-modal")) {
  customElements.define("c-quarantine-modal", CQuarantineModal);
}

export function openQuarantineModal(): void {
  let modal = document.querySelector("c-quarantine-modal") as CQuarantineModal | null;
  if (!modal) {
    modal = document.createElement("c-quarantine-modal") as CQuarantineModal;
    document.body.appendChild(modal);
  }
  modal.open();
}
