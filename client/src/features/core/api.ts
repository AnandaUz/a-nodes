import {
  getToken,
  refreshAccessToken,
} from "@services/auth.service";
import { router } from "@/router";
import type { INodeDB } from "@shared/types/INodeDB";

class API {
  private API_URL = import.meta.env.VITE_API_URL;
  readonly clientId: string =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

  async fetchWithAuth(
    path: string,
    options: RequestInit = {},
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

    const config: RequestInit = { method: "GET", ...options, headers };

    try {
      const response = await fetch(`${this.API_URL}${path}`, config);

      if (response.status === 401) {
        const newToken = await refreshAccessToken();
        if (!newToken) {
          if (!getToken()) {
            router.navigate("/welcome");
          }
          throw new Error("Сессия истекла");
        }
        headers.set("Authorization", `Bearer ${newToken}`);
        const retryResponse = await fetch(`${this.API_URL}${path}`, {
          ...config,
          headers,
        });
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("connection:online"));
        }
        return retryResponse;
      }

      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("connection:online"));
      }
      return response;
    } catch (err: any) {
      if (
        typeof window !== "undefined" &&
        err?.message !== "Сессия истекла"
      ) {
        window.dispatchEvent(new CustomEvent("connection:offline"));
      }
      throw err;
    }
  }

  async post<T = any>(path: string, body?: any): Promise<T> {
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

  async loadNodes(parentId?: string, since?: string | Date) {
    let query = "";
    if (since) {
      const sinceStr = since instanceof Date ? since.toISOString() : since;
      query = `?since=${encodeURIComponent(sinceStr)}`;
    }
    const res = await this.fetchWithAuth(
      `/nodes/${parentId ?? "root"}${query}`,
    );
    if (!res.ok) {
      console.warn("[ServerPersistence] Ошибка загрузки:", res.status);
      return;
    }
    return await res.json();
  }
  async saveNodes(nodes: INodeDB[]) {
    const prepared = nodes.map((node) =>
      Object.fromEntries(
        Object.entries(node).map(([k, v]) => [k, v === undefined ? null : v]),
      ),
    );
    const data = { nodes: prepared };

    const response = await this.fetchWithAuth("/nodes/saveNodes", {
      method: "PUT",
      body: JSON.stringify(data),
    });
    if (!response.ok) {
      let errMsg = `HTTP ${response.status}`;
      try {
        const errJson = await response.json();
        if (errJson?.message || errJson?.error) {
          errMsg = errJson.message || errJson.error;
        }
      } catch {}
      throw new Error(`Ошибка сохранения нод: ${errMsg}`);
    }
    const result = (await response.json()) as
      | { ids?: string[]; serverTime?: string }
      | string[];
    if (Array.isArray(result)) return result;
    return result.ids || [];
  }
  async deleteNode(id: string) {
    if (!id) return;
    const response = await this.fetchWithAuth(`/nodes/${id}`, {
      method: "DELETE",
    });
    if (!response.ok) {
      throw new Error(`Ошибка удаления ноды: HTTP ${response.status}`);
    }
    return response.ok;
  }
  async deleteNodesBatch(ids: string[]) {
    if (!ids || ids.length === 0) return;
    const response = await this.fetchWithAuth("/nodes", {
      method: "DELETE",
      body: JSON.stringify({ ids }),
    });
    if (!response.ok) {
      throw new Error(`Ошибка пакетного удаления нод: HTTP ${response.status}`);
    }
    return response.ok;
  }
  async toggleNodeOk(id: string) {
    if (!id) return;
    const response = await this.fetchWithAuth(`/nodes/${id}/toggle-ok`, {
      method: "PATCH",
    });
    if (!response.ok) {
      let errMsg = `HTTP ${response.status}`;
      try {
        const errJson = await response.json();
        if (errJson?.message || errJson?.error) {
          errMsg = errJson.message || errJson.error;
        }
      } catch {}
      throw new Error(`Ошибка переключения статуса задачи: ${errMsg}`);
    }
    return (await response.json()) as { success: boolean; id: string; ok: boolean };
  }
}

const api = new API();
export default api;
