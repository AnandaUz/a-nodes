import api from "@/features/core/api";
import type { INodeDB } from "@shared/types/INodeDB";
import { getToken } from "@services/auth.service";

const MAX_KEEPALIVE_BYTES = 48 * 1024;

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

  if (snapshot.length > 0) {
    const prepared = snapshot.map((node) =>
      Object.fromEntries(
        Object.entries(node).map(([k, v]) => [k, v === undefined ? null : v]),
      ),
    );

    const chunks: Array<typeof prepared> = [];
    let currentChunk: typeof prepared = [];
    let currentBytes = 0;

    for (const item of prepared) {
      const itemBytes = new TextEncoder().encode(JSON.stringify(item)).length;
      if (
        currentChunk.length > 0 &&
        currentBytes + itemBytes > MAX_KEEPALIVE_BYTES
      ) {
        chunks.push(currentChunk);
        currentChunk = [];
        currentBytes = 0;
      }
      currentChunk.push(item);
      currentBytes += itemBytes;
    }
    if (currentChunk.length > 0) {
      chunks.push(currentChunk);
    }

    for (const chunk of chunks) {
      try {
        fetch(`${API_URL}/nodes/saveNodes`, {
          method: "PUT",
          keepalive: true,
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
            "X-Client-Id": api.clientId,
          },
          body: JSON.stringify({ nodes: chunk }),
        }).catch(() => {});
      } catch {}
    }
  }

  if (deleteIds.length > 0) {
    const DELETE_CHUNK_SIZE = 500;
    for (let i = 0; i < deleteIds.length; i += DELETE_CHUNK_SIZE) {
      const chunk = deleteIds.slice(i, i + DELETE_CHUNK_SIZE);
      try {
        fetch(`${API_URL}/nodes`, {
          method: "DELETE",
          keepalive: true,
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
            "X-Client-Id": api.clientId,
          },
          body: JSON.stringify({ ids: chunk }),
        }).catch(() => {});
      } catch {}
    }
  }
}
