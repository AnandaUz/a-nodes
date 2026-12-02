import type { INodeDB, INodeSnapshot } from "@shared/types/INodeDB";
import type { LNode } from "./LNode/LNode";
import {
  applyServerState,
  isStaleServerState,
  type ApplyServerStateContext,
} from "./applyServerState";
import { logTextEdit } from "./textEditDebugLogger";

/**
 * Единый упорядоченный применитель входящего серверного состояния.
 *
 * Все источники — SSE-дельта, ответ на сохранение (`mergedNodes`) и отложенный
 * `pendingRemoteUpdate` — проходят через `applyIncomingState`, который решает:
 *  - `stale`     — состояние старше известной версии (`baseV`), отбрасывается;
 *  - `postponed` — нода защищена (редактируется/грязная): в `pendingRemoteUpdate`
 *                  остаётся только самое новое состояние (по `v`);
 *  - `applied`   — состояние накладывается через `applyServerState`.
 *
 * Локальные правки не проходят через применитель: они помечают ноду грязной
 * (`dirtyNodes`), что и делает её `isProtected` для входящих состояний.
 */
export type IncomingSource = "sse" | "saveResponse" | "pending";
export type IncomingResult = "applied" | "postponed" | "stale";

export interface IncomingStateContext {
  source: IncomingSource;
  /** Нода редактируется / грязная — входящее состояние нельзя накладывать сейчас. */
  isProtected: boolean;
  apply?: ApplyServerStateContext | undefined;
}

export function applyIncomingState(
  node: LNode,
  data: INodeSnapshot | INodeDB,
  ctx: IncomingStateContext,
): IncomingResult {
  if (isStaleServerState(node, data)) {
    logTextEdit("mutation:stale", node, {
      source: ctx.source,
      remoteV: data.v,
      baseV: node.baseV,
    });
    return "stale";
  }

  if (ctx.isProtected) {
    const pending = node.pendingRemoteUpdate;
    const pendingIsNewer =
      pending &&
      typeof pending.v === "number" &&
      typeof data.v === "number" &&
      pending.v > data.v;
    if (!pendingIsNewer) {
      node.pendingRemoteUpdate = data as INodeSnapshot;
    }
    logTextEdit("mutation:postponed", node, {
      source: ctx.source,
      remoteV: data.v,
      keptPendingV: node.pendingRemoteUpdate?.v,
    });
    return "postponed";
  }

  applyServerState(node, data, ctx.apply);

  const pending = node.pendingRemoteUpdate;
  if (
    pending &&
    (typeof pending.v !== "number" ||
      typeof data.v !== "number" ||
      pending.v <= data.v)
  ) {
    node.pendingRemoteUpdate = undefined;
  }
  return "applied";
}
