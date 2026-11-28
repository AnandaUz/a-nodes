import api from "../api";
import { getUser } from "@services/auth.service";
import {
  listPendingMutationEntriesForUser,
  removePendingMutationEntry,
  getAliveTabClientIds,
} from "@services/storage";
import { core } from "../core";

export class OutboxDrainer {
  private isDraining = false;
  private isDestroyed = false;

  init(): void {
    if (typeof window !== "undefined") {
      window.addEventListener("online", this.onOnline);
      window.addEventListener("auth:login", this.onAuthLogin);
    }
  }

  destroy(): void {
    this.isDestroyed = true;
    if (typeof window !== "undefined") {
      window.removeEventListener("online", this.onOnline);
      window.removeEventListener("auth:login", this.onAuthLogin);
    }
  }

  private onOnline = () => {
    void this.drainNow();
  };

  private onAuthLogin = () => {
    void this.drainNow();
  };

  async drainNow(): Promise<void> {
    if (this.isDraining || this.isDestroyed) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    const user = getUser();
    if (!user?.id) return;

    this.isDraining = true;
    try {
      const aliveTabs = await getAliveTabClientIds();
      const entries = await listPendingMutationEntriesForUser(user.id);
      const activeDeskId =
        core.serverPersistence?.deskId ??
        (core.serverPersistence as unknown as { opts?: { deskId?: string } })?.opts?.deskId;

      for (const entry of entries) {
        // Пропускаем мутации живых соседних вкладок
        if (entry.clientId !== api.clientId && aliveTabs.has(entry.clientId)) {
          continue;
        }

        // Если это активный деск текущей вкладки, его сохраняет локальный serverPersistence
        if (entry.deskId === activeDeskId && core.serverPersistence?.isSaving) {
          continue;
        }

        try {
          if (entry.nodes.length > 0) {
            await api.saveNodes(entry.nodes);
          }
          if (entry.deletedIds.length > 0) {
            await api.deleteNodesBatch(entry.deletedIds);
          }
          await removePendingMutationEntry(entry.storageKey);
        } catch (err) {
          console.warn("[OutboxDrainer] Ошибка дренажа очереди деска", entry.deskId, err);
        }
      }
    } finally {
      this.isDraining = false;
    }
  }
}

export const outboxDrainer = new OutboxDrainer();
