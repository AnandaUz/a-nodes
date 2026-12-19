import styleContent from "./c-node-revisions-modal.scss?inline";
import api, { type NodeRevisionItem } from "@/features/core/api";
import { core } from "@/features/core/core";
import type { LNode } from "@/features/nodes/LNode/LNode";
import { toDB } from "@shared/types/INodeDB";

const DATE_FORMATTER = new Intl.DateTimeFormat("ru-RU", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

function formatRevisionDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return DATE_FORMATTER.format(date);
}

export class CNodeRevisionsModal extends HTMLElement {
  private isRendered = false;
  private targetNode: LNode | null = null;
  private items: NodeRevisionItem[] = [];
  private isLoading = false;
  private errorMessage: string | null = null;
  private bodyEl: HTMLElement | null = null;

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

  open(node: LNode): void {
    this.targetNode = node;
    this.items = [];
    this.errorMessage = null;
    this.setAttribute("open", "");
    void this.loadRevisions();
  }

  close(): void {
    this.removeAttribute("open");
    this.targetNode = null;
  }

  private render(): void {
    if (!this.shadowRoot) return;
    this.shadowRoot.innerHTML = "";

    const style = document.createElement("style");
    style.textContent = styleContent;
    this.shadowRoot.appendChild(style);

    const dialog = document.createElement("div");
    dialog.className = "revisions-dialog";
    dialog.addEventListener("click", (e) => e.stopPropagation());

    const header = document.createElement("div");
    header.className = "revisions-header";

    const title = document.createElement("h3");
    title.textContent = "История изменений текста";

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "revisions-close-btn";
    closeBtn.setAttribute("aria-label", "Закрыть");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", () => this.close());

    header.append(title, closeBtn);

    const body = document.createElement("div");
    body.className = "revisions-body";
    this.bodyEl = body;

    dialog.append(header, body);
    this.shadowRoot.appendChild(dialog);

    this.addEventListener("click", (e) => {
      if (e.target === this) {
        this.close();
      }
    });
  }

  private async loadRevisions(): Promise<void> {
    const nodeId = this.targetNode?._id;
    if (!nodeId) {
      this.errorMessage = "Нода ещё не сохранена на сервере";
      this.renderBody();
      return;
    }

    this.isLoading = true;
    this.errorMessage = null;
    this.renderBody();

    try {
      this.items = await api.getNodeRevisions(nodeId);
    } catch (err) {
      this.errorMessage =
        err instanceof Error ? err.message : "Не удалось загрузить историю";
      this.items = [];
    } finally {
      this.isLoading = false;
      this.renderBody();
    }
  }

  private async handleRestore(rev: NodeRevisionItem, btn: HTMLButtonElement): Promise<void> {
    const node = this.targetNode;
    if (!node?._id) return;

    btn.disabled = true;
    btn.textContent = "Восстановление...";

    try {
      const result = await api.restoreNodeRevision(node._id, rev._id);
      const updated = result.node;
      const restoredText = typeof updated.t === "string" ? updated.t : rev.t;

      node.title = restoredText;
      (node as unknown as { setTitleText?: (t: string) => void }).setTitleText?.(
        restoredText,
      );
      if (typeof updated.v === "number") {
        node.v = updated.v;
        node.baseV = updated.v;
      }
      if (updated.lU) {
        node.lastUpdate = new Date(updated.lU);
      }
      node.lastSyncedSnapshot = {
        ...toDB(node),
        ...(typeof node.v === "number" ? { v: node.v, baseV: node.v } : {}),
      };
      core.nodeManager?.scheduleNodeUpdate(node);
      this.close();
    } catch (err) {
      btn.disabled = false;
      btn.textContent = "Восстановить";
      this.errorMessage =
        err instanceof Error ? err.message : "Не удалось восстановить ревизию";
      this.renderBody();
    }
  }

  private renderBody(): void {
    if (!this.bodyEl) return;
    this.bodyEl.innerHTML = "";

    if (this.isLoading) {
      const status = document.createElement("div");
      status.className = "revisions-status";
      status.textContent = "Загрузка истории...";
      this.bodyEl.appendChild(status);
      return;
    }

    if (this.errorMessage) {
      const errEl = document.createElement("div");
      errEl.className = "revisions-status is-error";
      errEl.textContent = this.errorMessage;
      this.bodyEl.appendChild(errEl);
      return;
    }

    if (this.items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "revisions-status";
      empty.textContent = "Для этой ноды пока нет сохранённых ревизий текста.";
      this.bodyEl.appendChild(empty);
      return;
    }

    for (const rev of this.items) {
      const card = document.createElement("div");
      card.className = "revision-card";

      const meta = document.createElement("div");
      meta.className = "revision-meta";

      const info = document.createElement("div");
      info.className = "revision-info";

      const vBadge = document.createElement("span");
      vBadge.className = "revision-version";
      vBadge.textContent = `v${rev.v}`;

      const dateSpan = document.createElement("span");
      dateSpan.textContent = formatRevisionDate(rev.createdAt);

      const lenSpan = document.createElement("span");
      lenSpan.className = "revision-length";
      lenSpan.textContent = `${rev.t.length} симв.`;

      info.append(vBadge, dateSpan, lenSpan);

      const actions = document.createElement("div");
      actions.className = "revision-actions";

      const restoreBtn = document.createElement("button");
      restoreBtn.type = "button";
      restoreBtn.className = "revision-restore-btn";
      restoreBtn.textContent = "Восстановить";
      restoreBtn.addEventListener("click", () => {
        void this.handleRestore(rev, restoreBtn);
      });

      actions.appendChild(restoreBtn);
      meta.append(info, actions);

      const textEl = document.createElement("pre");
      textEl.className = "revision-text";
      textEl.textContent = rev.t;

      card.append(meta, textEl);
      this.bodyEl.appendChild(card);
    }
  }
}

if (!customElements.get("c-node-revisions-modal")) {
  customElements.define("c-node-revisions-modal", CNodeRevisionsModal);
}

export function openNodeRevisionsModal(node: LNode): void {
  let modal = document.querySelector("c-node-revisions-modal") as
    | CNodeRevisionsModal
    | null;
  if (!modal) {
    modal = document.createElement(
      "c-node-revisions-modal",
    ) as CNodeRevisionsModal;
    document.body.appendChild(modal);
  }
  modal.open(node);
}
