import type { LNode } from "../nodes/LNode/LNode";
import { toDB, type INodeDB } from "@shared/types/INodeDB";
import { cloneExDataForCopy } from "@shared/types/IExData";
import { core } from "./core";

export class Clipboard {
  private consumedCutIds = new Set<string>();

  isCutConsumed(id: string): boolean {
    return this.consumedCutIds.has(id);
  }

  markCutConsumed(ids: string[]): void {
    for (const id of ids) {
      if (id) this.consumedCutIds.add(id);
    }
  }

  nodesToPlainText(nodes: LNode[]): string {
    const sortedNodes = [...nodes].sort(
      (a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0),
    );

    const lines: string[] = [];
    let prevBottom: number | null = null;

    for (const node of sortedNodes) {
      const rawTitle =
        (node.clones?.sourceNode ? node.clones.sourceNode.title : node.title) ??
        "";

      const tab = node.list?.tab ?? 0;
      const indent = tab > 0 ? " ".repeat(tab * 2) : "";
      const line = `${indent}${rawTitle}`;

      const nodeY = node.y ?? 0;
      const nodeHeight = node.vNode?.height || 26;

      if (
        prevBottom !== null &&
        nodeY - prevBottom > 20 &&
        lines.length > 0 &&
        lines[lines.length - 1] !== ""
      ) {
        lines.push("");
      }

      lines.push(line);
      prevBottom = Math.max(prevBottom ?? nodeY, nodeY + nodeHeight);
    }

    return lines.join("\n");
  }

  async copyVNode(nodes: LNode[], options?: { isCut?: boolean }) {
    const isCut = Boolean(options?.isCut);
    if (isCut) {
      for (const n of nodes) {
        if (n._id) this.consumedCutIds.delete(n._id);
      }
    }
    // Собираем всё поддерево выделенных нод, включая дочерние
    const subgraphNodes = new Set<LNode>();
    for (const node of nodes) {
      subgraphNodes.add(node);
      node.list?.forEachChildren((child) => {
        subgraphNodes.add(child);
      });
    }

    const selectedNodes = Array.from(subgraphNodes);
    selectedNodes.forEach((n) => {
      core.nodeManager?.ensureLID(n);
    });
    const selectedLIDs = new Set<number>();
    selectedNodes.forEach((n) => {
      if (n.lID !== undefined) selectedLIDs.add(n.lID);
    });

    // Человеко-читаемый вид — для вставки в блокнот/Word/TG
    const plainText = this.nodesToPlainText(selectedNodes);

    // Сериализуем ноды в формат INodeDB. Связи с родителем сохраняем ТОЛЬКО если родитель тоже скопирован.
    const nodesData: INodeDB[] = selectedNodes.map((n) => {
      const db = toDB(n);
      if (db.exData) {
        db.exData = cloneExDataForCopy(db.exData);
      }
      // Если родитель не среди скопированных нод, сбрасываем привязку к родителю
      if (n.list?.parentLID && !selectedLIDs.has(n.list.parentLID)) {
        db.L = undefined;
        db.x = n.x;
        db.y = n.y;
      }
      db.K = null;
      return db;
    });

    // Структурированные данные — для вставки в своё приложение
    const appData = JSON.stringify({
      type: "a-nodes",
      nodes: nodesData,
      ...(isCut ? { isCut: true } : {}),
    });

    const item = new ClipboardItem({
      "text/plain": new Blob([plainText], { type: "text/plain" }),
      "text/html": new Blob(
        [
          `<span data-a-nodes="${this.escapeHtml(appData)}" style="white-space: pre-wrap;">${this.escapeHtmlText(plainText)}</span>`,
        ],
        { type: "text/html" },
      ),
    });

    try {
      await navigator.clipboard.write([item]);
    } catch {
      await navigator.clipboard.writeText(plainText);
    }
  }

  private escapeHtmlText(str: string): string {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/'/g, "&#39;")
      .replace(/"/g, "&quot;");
  }

  async paste(): Promise<{ nodes?: INodeDB[]; text?: string; isCut?: boolean }> {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.read) {
        const items = await navigator.clipboard.read();

        for (const item of items) {
          if (item.types.includes("text/html")) {
            const blob = await item.getType("text/html");
            const html = await blob.text();

            const match = html.match(/data-a-nodes=(?:"([^"]+)"|'([^']+)')/);
            const rawVal = match ? (match[1] || match[2]) : null;
            if (rawVal) {
              try {
                const data = JSON.parse(this.unescapeHtml(rawVal));
                if (data.type === "a-nodes" && Array.isArray(data.nodes)) {
                  return { nodes: data.nodes, isCut: Boolean(data.isCut) };
                }
              } catch {}
            }
          }
        }
      }
    } catch {}

    // fallback — обычный текст
    try {
      const text = await navigator.clipboard.readText();
      return { text };
    } catch {
      return {};
    }
  }

  private unescapeHtml(str: string): string {
    return str
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&");
  }
}
