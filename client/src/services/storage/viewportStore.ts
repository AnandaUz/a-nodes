import { STORAGE_KEYS, LEGACY_STORAGE_KEYS, getScopedDeskId } from "./storageKeys";

export interface ViewportStateRecord {
  x: number;
  y: number;
  scale: number;
  updatedAt: number;
}

export interface ViewportCoords {
  x: number;
  y: number;
  scale: number;
}

const MAX_VIEWPORTS = 30;

class ViewportStore {
  private readRegistry(): Record<string, ViewportStateRecord> {
    if (typeof localStorage === "undefined") return {};
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.VIEWPORTS);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return typeof parsed === "object" && parsed !== null ? parsed : {};
    } catch {
      return {};
    }
  }

  private writeRegistry(registry: Record<string, ViewportStateRecord>): void {
    if (typeof localStorage === "undefined") return;
    try {
      localStorage.setItem(STORAGE_KEYS.VIEWPORTS, JSON.stringify(registry));
    } catch (e) {
      console.warn("[ViewportStore] Ошибка записи viewports в localStorage:", e);
    }
  }

  getViewport(deskId: string): ViewportCoords | null {
    const key = getScopedDeskId(deskId);
    const registry = this.readRegistry();
    const entry = registry[key] ?? (key !== deskId ? registry[deskId] : undefined);
    if (
      entry &&
      Number.isFinite(entry.x) &&
      Number.isFinite(entry.y) &&
      Number.isFinite(entry.scale) &&
      entry.scale > 0
    ) {
      return { x: entry.x, y: entry.y, scale: entry.scale };
    }

    // Миграция старого ключа
    if (typeof localStorage !== "undefined") {
      const legacyKey = `${LEGACY_STORAGE_KEYS.VIEWPORT_PREFIX}${deskId}`;
      try {
        const raw = localStorage.getItem(legacyKey);
        if (raw) {
          const parsed = JSON.parse(raw) as ViewportCoords;
          if (
            parsed &&
            Number.isFinite(parsed.x) &&
            Number.isFinite(parsed.y) &&
            Number.isFinite(parsed.scale) &&
            parsed.scale > 0
          ) {
            this.saveViewport(deskId, parsed);
            localStorage.removeItem(legacyKey);
            return parsed;
          }
        }
      } catch {}
    }

    return null;
  }

  saveViewport(deskId: string, coords: ViewportCoords): void {
    if (
      !Number.isFinite(coords.x) ||
      !Number.isFinite(coords.y) ||
      !Number.isFinite(coords.scale) ||
      coords.scale <= 0
    ) {
      return;
    }
    const key = getScopedDeskId(deskId);
    const registry = this.readRegistry();
    registry[key] = {
      x: coords.x,
      y: coords.y,
      scale: coords.scale,
      updatedAt: Date.now(),
    };

    // Ограничение LRU до MAX_VIEWPORTS
    const entries = Object.entries(registry);
    if (entries.length > MAX_VIEWPORTS) {
      entries.sort((a, b) => (a[1].updatedAt || 0) - (b[1].updatedAt || 0));
      const excess = entries.length - MAX_VIEWPORTS;
      for (let i = 0; i < excess; i++) {
        const item = entries[i];
        if (item) {
          delete registry[item[0]];
        }
      }
    }

    this.writeRegistry(registry);

    if (typeof localStorage !== "undefined") {
      try {
        localStorage.removeItem(`${LEGACY_STORAGE_KEYS.VIEWPORT_PREFIX}${deskId}`);
      } catch {}
    }
  }

  clearViewports(): void {
    if (typeof localStorage === "undefined") return;
    try {
      localStorage.removeItem(STORAGE_KEYS.VIEWPORTS);
    } catch {}
  }
}

export const viewportStore = new ViewportStore();
