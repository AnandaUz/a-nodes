import api from "@/features/core/api";
import type { INodeDB } from "@shared/types/INodeDB";
import { getToken } from "@services/auth.service";

export const MAX_KEEPALIVE_BYTES = 52 * 1024;

/** Синхронный сброс грязных нод и удалений через keepalive fetch (при закрытии/перезагрузке вкладки) */
export function flushPendingViaKeepalive(
  snapshot: INodeDB[],
  deleteIds: string[],
  fallbackToken?: string,
): void {
  if (snapshot.length === 0 && deleteIds.length === 0) return;

  const token =
    (document.cookie.match(/(?:^|;\s*)token=([^;]+)/) || [])[1] ||
    getToken() ||
    fallbackToken;
  if (!token) return;

  const API_URL = import.meta.env.VITE_API_URL;
  const encoder = new TextEncoder();
  let remainingBudget = MAX_KEEPALIVE_BYTES;

  let deleteBody: string | null = null;
  if (deleteIds.length > 0) {
    const deleteWrapperBytes = encoder.encode('{"ids":[]}').length;
    if (remainingBudget > deleteWrapperBytes) {
      const acceptedIds: string[] = [];
      let currentDeleteBytes = deleteWrapperBytes;
      for (const id of deleteIds) {
        const idBytes = encoder.encode(JSON.stringify(id)).length;
        const sepBytes = acceptedIds.length > 0 ? 1 : 0;
        if (currentDeleteBytes + sepBytes + idBytes > remainingBudget) {
          break;
        }
        acceptedIds.push(id);
        currentDeleteBytes += sepBytes + idBytes;
      }
      if (acceptedIds.length > 0) {
        deleteBody = JSON.stringify({ ids: acceptedIds });
        remainingBudget = Math.max(
          0,
          MAX_KEEPALIVE_BYTES - encoder.encode(deleteBody).length,
        );
      }
    }
  }

  let putBody: string | null = null;
  if (snapshot.length > 0) {
    const nodesWrapperBytes = encoder.encode('{"nodes":[]}').length;
    if (remainingBudget > nodesWrapperBytes) {
      const acceptedNodes: Record<string, unknown>[] = [];
      let currentPutBytes = nodesWrapperBytes;

      for (const node of snapshot) {
        const preparedItem = Object.fromEntries(
          Object.entries(node).map(([k, v]) => [k, v === undefined ? null : v]),
        );
        const itemBytes = encoder.encode(JSON.stringify(preparedItem)).length;
        const sepBytes = acceptedNodes.length > 0 ? 1 : 0;
        if (currentPutBytes + sepBytes + itemBytes <= remainingBudget) {
          acceptedNodes.push(preparedItem);
          currentPutBytes += sepBytes + itemBytes;
        }
      }

      if (acceptedNodes.length > 0) {
        putBody = JSON.stringify({ nodes: acceptedNodes });
      }
    }
  }

  if (putBody) {
    try {
      fetch(`${API_URL}/nodes/saveNodes`, {
        method: "PUT",
        keepalive: true,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "X-Client-Id": api.clientId,
        },
        body: putBody,
      }).catch(() => {});
    } catch {}
  }

  if (deleteBody) {
    try {
      fetch(`${API_URL}/nodes`, {
        method: "DELETE",
        keepalive: true,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "X-Client-Id": api.clientId,
        },
        body: deleteBody,
      }).catch(() => {});
    } catch {}
  }
}
