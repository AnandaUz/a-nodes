import {
  getToken,
  refreshAccessToken,
} from "@services/auth.service";
import { router } from "@/router";
import { saveAuthRedirect } from "@/services/auth.guard";
import type { INodeDB } from "@shared/types/INodeDB";

export interface TrashNodeItem {
  _id: string;
  T: number;
  t: string;
  lU: string;
  pI: string | null;
  pageTitle: string;
}

export interface RestoreTrashResult {
  success: boolean;
  restoredIds: string[];
  deskId: string;
  serverTime: string;
  affectedPageIds: string[];
}

export interface NodeRevisionItem {
  _id: string;
  nodeId: string;
  v: number;
  t: string;
  createdAt: string;
}

export interface NodeBodyResponse {
  nodeId: string;
  fullText: string;
  hash: string;
  byteLength: number;
  updatedAt: string;
}

class API {
  private API_URL = import.meta.env.VITE_API_URL;
  readonly clientId: string =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

  private buildSignal(
    callerSignal: AbortSignal | null | undefined,
    timeoutMs: number,
  ): AbortSignal | undefined {
    let signal: AbortSignal | undefined = callerSignal ?? undefined;
    if (
      typeof AbortSignal !== "undefined" &&
      typeof AbortSignal.timeout === "function"
    ) {
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const abortSignalWithAny = AbortSignal as typeof AbortSignal & {
        any?: (signals: AbortSignal[]) => AbortSignal;
      };
      if (signal && typeof abortSignalWithAny.any === "function") {
        signal = abortSignalWithAny.any([signal, timeoutSignal]);
      } else if (!signal) {
        signal = timeoutSignal;
      }
    }
    return signal;
  }

  async fetchWithAuth(
    path: string,
    options: RequestInit = {},
    timeoutMs = 25000,
  ): Promise<Response> {
    const headers = new Headers(options.headers);
    const token = getToken();

    if (!headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    if (token && !headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    if (!headers.has("X-Client-Id")) {
      headers.set("X-Client-Id", this.clientId);
    }

    let activeSignal = this.buildSignal(options.signal, timeoutMs);

    const config: RequestInit = { method: "GET", ...options, headers };
    if (activeSignal) {
      config.signal = activeSignal;
    }

    try {
      const response = await fetch(`${this.API_URL}${path}`, config);

      if (response.status === 401) {
        const newToken = await refreshAccessToken();
        if (!newToken) {
          if (!getToken()) {
            saveAuthRedirect();
            if (
              typeof window !== "undefined" &&
              window.location.pathname !== "/welcome"
            ) {
              router.navigate("/welcome");
            }
          }
          const authErr = new Error("Сессия истекла (HTTP 401)") as Error & {
            status?: number;
          };
          authErr.status = 401;
          throw authErr;
        }
        headers.set("Authorization", `Bearer ${newToken}`);
        activeSignal = this.buildSignal(options.signal, timeoutMs);
        const retryConfig: RequestInit = {
          ...config,
          headers,
          ...(activeSignal ? { signal: activeSignal } : {}),
        };
        const retryResponse = await fetch(`${this.API_URL}${path}`, retryConfig);
        return retryResponse;
      }

      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("connection:online"));
      }
      return response;
    } catch (err: unknown) {
      const errObj =
        err && typeof err === "object"
          ? (err as { name?: string; status?: number; message?: string })
          : null;
      const isAbort =
        errObj?.name === "AbortError" ||
        (err instanceof Error && err.name === "AbortError") ||
        Boolean(activeSignal?.aborted);
      if (
        typeof window !== "undefined" &&
        !isAbort &&
        errObj?.status !== 401 &&
        !String(errObj?.message || "").includes("Сессия истекла")
      ) {
        window.dispatchEvent(new CustomEvent("connection:offline"));
      }
      throw err;
    }
  }

  async get<T = unknown>(path: string, init?: RequestInit): Promise<T> {
    const res = await this.fetchWithAuth(path, { ...init, method: "GET" });
    if (!res.ok) {
      throw new Error(`GET ${path} failed with HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  }

  async post<T = unknown>(path: string, body?: unknown): Promise<T> {
    const opts: RequestInit = { method: "POST" };
    if (body !== undefined) {
      opts.body = JSON.stringify(body);
    }
    const res = await this.fetchWithAuth(path, opts);
    if (!res.ok) {
      throw new Error(`POST ${path} failed with HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  }

  async loadManifest(
    deskId: string,
    signal?: AbortSignal,
  ): Promise<{ versions: Record<string, number>; serverTime: string }> {
    return this.get<{ versions: Record<string, number>; serverTime: string }>(
      `/nodes/${deskId}/manifest`,
      signal ? { signal } : undefined,
    );
  }

  async loadPlanSubtree(
    deskId: string,
    signal?: AbortSignal,
  ): Promise<{
    nodes: INodeDB[];
    pageBreadcrumbs: Record<string, Array<{ title: string; sepBefore?: "frame" | "parent" }>>;
    listAncestorsByNodeId: Record<string, Array<{ title: string; sepBefore?: "frame" | "parent" }>>;
  }> {
    return this.get(
      `/nodes/${deskId || "root"}/plan-subtree`,
      signal ? { signal } : undefined,
    );
  }

  async loadNodes(
    parentId?: string,
    since?: string | Date,
    signal?: AbortSignal,
    afterSeq?: number,
  ) {
    let query = "";
    if (typeof afterSeq === "number" && Number.isInteger(afterSeq) && afterSeq >= 0) {
      query = `?afterSeq=${afterSeq}`;
    } else if (since) {
      const sinceStr = since instanceof Date ? since.toISOString() : since;
      query = `?since=${encodeURIComponent(sinceStr)}`;
    }
    const res = await this.fetchWithAuth(
      `/nodes/${parentId ?? "root"}${query}`,
      signal ? { signal } : {},
    );
    if (!res.ok) {
      console.warn("[ServerPersistence] Ошибка загрузки:", res.status);
      return;
    }
    return await res.json();
  }
  async saveNodes(nodes: INodeDB[], signal?: AbortSignal, mutationId?: string) {
    const prepared = nodes.map((node) =>
      Object.fromEntries(
        Object.entries(node).map(([k, v]) => [k, v === undefined ? null : v]),
      ),
    );
    const data = { nodes: prepared };

    const opts: RequestInit = {
      method: "PUT",
      body: JSON.stringify(data),
      ...(mutationId ? { headers: { "X-Mutation-Id": mutationId } } : {}),
    };
    if (signal) opts.signal = signal;

    const response = await this.fetchWithAuth("/nodes/saveNodes", opts);
    if (!response.ok) {
      let errMsg = `HTTP ${response.status}`;
      try {
        const errJson = await response.json();
        if (errJson?.message || errJson?.error) {
          errMsg = `HTTP ${response.status}: ${errJson.message || errJson.error}`;
        }
        if (Array.isArray(errJson?.details) && errJson.details.length > 0) {
          const detailsStr = (
            errJson.details as Array<{ path?: string; message?: string }>
          )
            .map((d) => `${d.path ? d.path + ": " : ""}${d.message ?? ""}`)
            .join("; ");
          errMsg = `${errMsg} (${detailsStr})`;
        }
      } catch {}
      const err = new Error(`Ошибка сохранения нод: ${errMsg}`) as Error & {
        status?: number;
      };
      err.status = response.status;
      throw err;
    }
    const result = (await response.json()) as
      | {
          ids?: string[];
          versions?: Record<string, number>;
          serverTime?: string;
          rejectedDeletedIds?: string[];
          mergedNodes?: INodeDB[];
          reassignedLIDs?: Record<string, number>;
          affectedPageIds?: string[];
          movedOutIdsByDesk?: Record<string, string[]>;
          deskSeqByDesk?: Record<string, number>;
        }
      | string[];
    return result;
  }
  async deleteNode(id: string, signal?: AbortSignal) {
    if (!id) return;
    const opts: RequestInit = { method: "DELETE" };
    if (signal) opts.signal = signal;
    const response = await this.fetchWithAuth(`/nodes/${id}`, opts);
    if (!response.ok) {
      throw new Error(`Ошибка удаления ноды: HTTP ${response.status}`);
    }
    return response.ok;
  }
  async deleteNodesBatch(ids: string[], signal?: AbortSignal) {
    if (!ids || ids.length === 0) return { ok: true, ids: [] };
    const opts: RequestInit = {
      method: "DELETE",
      body: JSON.stringify({ ids }),
    };
    if (signal) opts.signal = signal;
    const response = await this.fetchWithAuth("/nodes", opts);
    if (!response.ok) {
      throw new Error(`Ошибка пакетного удаления нод: HTTP ${response.status}`);
    }
    const json = (await response.json()) as {
      success?: boolean;
      ids?: string[];
      serverTime?: string;
      affectedPageIds?: string[];
      deskSeqByDesk?: Record<string, number>;
    };
    return {
      ok: true,
      serverTime: json?.serverTime,
      affectedPageIds: json?.affectedPageIds,
      deskSeqByDesk: json?.deskSeqByDesk,
      ids: json?.ids ?? ids,
    };
  }

  async getTrashNodes(signal?: AbortSignal): Promise<TrashNodeItem[]> {
    const res = await this.get<{ items: TrashNodeItem[] }>(
      "/nodes/trash",
      signal ? { signal } : undefined,
    );
    return Array.isArray(res?.items) ? res.items : [];
  }

  async restoreTrashNode(id: string): Promise<RestoreTrashResult> {
    return this.post<RestoreTrashResult>(`/nodes/trash/${id}/restore`);
  }

  async purgeTrashNode(
    id: string,
  ): Promise<{ success: boolean; deletedId: string; deletedCount: number }> {
    const res = await this.fetchWithAuth(`/nodes/trash/${id}`, {
      method: "DELETE",
    });
    if (!res.ok) {
      throw new Error(`Ошибка удаления ноды из базы: HTTP ${res.status}`);
    }
    return (await res.json()) as {
      success: boolean;
      deletedId: string;
      deletedCount: number;
    };
  }

  async clearAllTrash(): Promise<{ success: boolean; deletedCount: number }> {
    const res = await this.fetchWithAuth("/nodes/trash", {
      method: "DELETE",
    });
    if (!res.ok) {
      throw new Error(`Ошибка очистки корзины: HTTP ${res.status}`);
    }
    return (await res.json()) as { success: boolean; deletedCount: number };
  }

  async reorderOutNodes(
    targetPageId: string,
    updates: Array<{
      nodeId: string;
      parentLID: number;
      tab: number;
      index: number;
    }>,
  ): Promise<{ success: boolean; updatedCount: number; serverTime: string }> {
    const res = await this.fetchWithAuth("/nodes/reorder-out", {
      method: "PUT",
      body: JSON.stringify({ targetPageId, updates }),
    });
    if (!res.ok) {
      throw new Error(`Ошибка обновления порядка OUT-нод: HTTP ${res.status}`);
    }
    return (await res.json()) as {
      success: boolean;
      updatedCount: number;
      serverTime: string;
    };
  }

  async deleteNodesFamily(
    ids: string[],
    withClones: boolean,
  ): Promise<{
    success: boolean;
    deletedIds: string[];
    updatedIds: string[];
    promotedIds: string[];
    affectedPageIds: string[];
    beforeSnapshots: NodeMutationSnapshot[];
    afterSnapshots: NodeMutationSnapshot[];
    serverTime: string;
  }> {
    const res = await this.fetchWithAuth("/nodes/delete-family", {
      method: "POST",
      body: JSON.stringify({ ids, withClones }),
    });
    if (!res.ok) {
      throw new Error(`Ошибка удаления семейства нод: HTTP ${res.status}`);
    }
    return (await res.json()) as {
      success: boolean;
      deletedIds: string[];
      updatedIds: string[];
      promotedIds: string[];
      affectedPageIds: string[];
      beforeSnapshots: NodeMutationSnapshot[];
      afterSnapshots: NodeMutationSnapshot[];
      serverTime: string;
    };
  }

  async applyFamilySnapshots(
    snapshots: NodeMutationSnapshot[],
  ): Promise<{
    success: boolean;
    updatedIds: string[];
    affectedPageIds: string[];
    serverTime: string;
  }> {
    const res = await this.fetchWithAuth("/nodes/apply-family-snapshots", {
      method: "POST",
      body: JSON.stringify({ snapshots }),
    });
    if (!res.ok) {
      throw new Error(`Ошибка применения снимков семейства: HTTP ${res.status}`);
    }
    return (await res.json()) as {
      success: boolean;
      updatedIds: string[];
      affectedPageIds: string[];
      serverTime: string;
    };
  }

  async syncCloneFamilyRepeatMode(payload: {
    nodeIds: string[];
    mode?: number | undefined;
    date?: string | null | undefined;
    hiddenBD?: boolean | undefined;
    clear?: boolean | undefined;
  }): Promise<{
    success: boolean;
    updatedIds: string[];
    affectedPageIds: string[];
    serverTime: string;
  }> {
    const res = await this.fetchWithAuth("/nodes/repeat-family", {
      method: "PUT",
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(`Ошибка синхронизации режима повтора: HTTP ${res.status}`);
    }
    return (await res.json()) as {
      success: boolean;
      updatedIds: string[];
      affectedPageIds: string[];
      serverTime: string;
    };
  }

  async getNodeRevisions(nodeId: string): Promise<NodeRevisionItem[]> {
    const res = await this.fetchWithAuth(`/nodes/${encodeURIComponent(nodeId)}/revisions`);
    if (!res.ok) {
      throw new Error(`Ошибка загрузки истории текста: HTTP ${res.status}`);
    }
    return (await res.json()) as NodeRevisionItem[];
  }

  async restoreNodeRevision(
    nodeId: string,
    revId: string,
  ): Promise<{ success: boolean; node: INodeDB; serverTime: string }> {
    const res = await this.fetchWithAuth(
      `/nodes/${encodeURIComponent(nodeId)}/revisions/${encodeURIComponent(revId)}/restore`,
      { method: "POST" },
    );
    if (!res.ok) {
      throw new Error(`Ошибка восстановления ревизии: HTTP ${res.status}`);
    }
    return (await res.json()) as { success: boolean; node: INodeDB; serverTime: string };
  }

  async getNodeBody(nodeId: string): Promise<NodeBodyResponse> {
    const res = await this.fetchWithAuth(`/nodes/${encodeURIComponent(nodeId)}/body`);
    if (!res.ok) {
      throw new Error(`Ошибка загрузки тела заметки: HTTP ${res.status}`);
    }
    return (await res.json()) as NodeBodyResponse;
  }
}

export interface NodeMutationSnapshot {
  _id: string;
  inTrash: boolean;
  T?: number;
  t?: string;
  c?: string | null;
  A?: number | null;
  s?: number | null;
  D?: number | null;
}

const api = new API();
export default api;
