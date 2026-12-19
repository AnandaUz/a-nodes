import { Store, EVENTS } from "./store";
import api from "./api";
import { isNodeVisibleInMode } from "../desk/planVisibility";
import { NodeRenderer } from "@/features/nodes/nodeRenderer";
import { Desk } from "@features/desk/desk";
import { getToken, getUser } from "@services/auth.service";
import { ServerPersistence } from "./serverPersistence";
import { NodeManager } from "@features/nodes/NodeManager";
import { initCommands, resetCommands } from "./commands";
import { History } from "@features/core/history";
import { SelectManager } from "@/features/core/SelectManager/SelectManager";
import { LinksManager } from "@/features/core/LinksManager";
import { LinksRenderer } from "@/features/links/LinksRenderer";
import { LinkDrawController } from "@/features/links/LinkDrawController";
import { LinkCutController } from "@/features/links/LinkCutController";
import { Clipboard } from "@features/core/Clipboard";
import { CPopupSort } from "@/components/c-popup-sort/c-popup-sort";
import { CNodeContextMenu } from "@/components/c-node-context-menu";
import { breadcrumbsService } from "@/features/breadcrumbs/breadcrumbsService";
import Tools from "./Tools";
import { reInitAllNodes } from "../nodes/nodeLifecycle";
import { createModeStore, type ReactiveModeStore } from "./modeStore";
import { ViewportCuller } from "../desk/viewportCuller";

export { EVENTS };
export class Core {
  store!: Store;
  nodeManager!: NodeManager;
  nodeRenderer!: NodeRenderer;
  selectManager!: SelectManager;
  links!: LinksManager;
  linksRenderer!: LinksRenderer;
  linkDraw!: LinkDrawController;
  linkCut!: LinkCutController;
  desk!: Desk;
  viewportCuller!: ViewportCuller;
  // localPersistence: LocalPersistence;
  serverPersistence!: ServerPersistence;
  history!: History;
  clipboard!: Clipboard;
  popupSort: CPopupSort = new CPopupSort();
  nodeContextMenu: CNodeContextMenu = new CNodeContextMenu();
  private unsubscribers: (() => void)[] = [];
  private abortController = new AbortController();
  private initGeneration = 0;
  private planSubtreeAbortController: AbortController | null = null;

  mode: ReactiveModeStore;

  constructor() {
    this.history = new History();
    this.clipboard = new Clipboard();

    this.mode = createModeStore(
      {
        textEditing: false,
        selectMoving: false,
        textNode: false,
        threads: false,
        threads_selected: false,
        selectedVNodeCount: 0,
        deskId: "root",
        wasMoving: false, //переменная для того чтобы клик не снимал выделения
        scale: 1,
        inputMode: Tools.getInputMode(),
        isPinching: false,
        lastPinchEndTime: 0,
        mobile_mode: {
          navigation: false,
          adding: false,
          select: false,
        },
        mouseStatus: {
          shift: false,
          ctrl: false,
          alt: false,
        },
        isShiftDrag: false,
        planMode: false,
      },
      (key, value) => {
        this.store?.emit(EVENTS.mode.changed, { key, value });
      },
    );

    this.bindModifierListeners();
  }

  private bindModifierListeners() {
    this.abortController.abort();
    this.abortController = new AbortController();

    const updateModifiers = (e: MouseEvent | KeyboardEvent) => {
      this.mode.mouseStatus.shift = e.shiftKey;
      this.mode.mouseStatus.ctrl = e.ctrlKey;
      this.mode.mouseStatus.alt = e.altKey;
    };
    const resetModifiers = () => {
      this.mode.mouseStatus.shift = false;
      this.mode.mouseStatus.ctrl = false;
      this.mode.mouseStatus.alt = false;
      this.mode.isPinching = false;
    };

    window.addEventListener(
      "pointerdown",
      updateModifiers,
      { capture: true, signal: this.abortController.signal },
    );
    window.addEventListener(
      "pointerup",
      updateModifiers,
      { capture: true, signal: this.abortController.signal },
    );
    window.addEventListener(
      "pointermove",
      updateModifiers,
      { capture: true, signal: this.abortController.signal },
    );
    window.addEventListener(
      "keydown",
      updateModifiers,
      { capture: true, signal: this.abortController.signal },
    );
    window.addEventListener(
      "keyup",
      updateModifiers,
      { capture: true, signal: this.abortController.signal },
    );
    window.addEventListener(
      "blur",
      resetModifiers,
      { signal: this.abortController.signal },
    );
  }

  private resetMode(deskId: string) {
    this.mode.textEditing = false;
    this.mode.selectMoving = false;
    this.mode.textNode = false;
    this.mode.threads = false;
    this.mode.threads_selected = false;
    this.mode.selectedVNodeCount = 0;
    this.mode.deskId = deskId;
    this.mode.wasMoving = false;
    this.mode.isPinching = false;
    this.mode.isShiftDrag = false;
    this.mode.planMode = false;
    this.mode.mobile_mode = {
      navigation: false,
      adding: false,
      select: false,
    };
    this.mode.mouseStatus = {
      shift: false,
      ctrl: false,
      alt: false,
    };
  }

  async init(_params: Record<string, string>) {
    const generation = ++this.initGeneration;
    this.bindModifierListeners();

    const currentPath = window.location.pathname.replace(/\/+$/, "");
    const deskId = _params.id || currentPath.split("/").pop() || "root";
    this.resetMode(deskId);
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      this.mode.planMode = params.get("mode") === "plan";
    }

    this.store = new Store();

    this.unsubscribers.push(
      this.store.on(EVENTS.NodeManager.reInitAlnodes, () => {
        reInitAllNodes(this.nodeManager);
      }),
      this.store.on(EVENTS.server.loaded, (snapshot) => {
        this.nodeManager.loadSnapshot(snapshot);
        const user = getUser();
        const isHome =
          this.mode.deskId === "root" ||
          Boolean(
            user?.settings?.homeId && this.mode.deskId === user.settings.homeId,
          );

        if (isHome) {
          breadcrumbsService.clear();
        } else if (snapshot.breadcrumbs) {
          breadcrumbsService.setItems(snapshot.breadcrumbs);
        } else {
          breadcrumbsService.clear();
        }
        if (this.mode.planMode) {
          void this.loadPlanSubtree();
        }
      }),
      this.store.on(EVENTS.node.updated, (node) => {
        if (node && node._id && node._id === this.mode.deskId) {
          breadcrumbsService.updateItemTitle(node._id, node.title || "");
        }
      }),
    );

    this.desk = new Desk();
    this.nodeManager = new NodeManager();
    this.links = new LinksManager();
    this.linksRenderer = new LinksRenderer();
    this.linkDraw = new LinkDrawController();
    this.linkCut = new LinkCutController();
    this.nodeRenderer = new NodeRenderer();
    this.viewportCuller = new ViewportCuller();
    this.unsubscribers.push(() => this.viewportCuller.destroy());

    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("loader:show"));
    }

    try {
      const container = document.getElementById("main")!;

      const token = getToken() ?? undefined;

      this.desk.mount(container);
      this.nodeManager.init();
      this.nodeRenderer.init();
      this.linksRenderer.init();
      this.linkCut.init();

      this.selectManager = new SelectManager();
      initCommands();

      this.serverPersistence = new ServerPersistence({
        apiUrl: "/api/nodes",
        deskId: deskId,
        token: token,
      });
      if (typeof document !== "undefined" && "fonts" in document) {
        await Promise.race([
          document.fonts.ready,
          new Promise((resolve) => setTimeout(resolve, 150)),
        ]);
      }
      if (this.initGeneration !== generation) return;

      await Promise.race([
        this.serverPersistence.init(),
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]);
      if (this.initGeneration !== generation) return;
    } finally {
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("loader:hide"));
      }
    }
  }
  unmount() {
    this.initGeneration++;
    this.abortController.abort();
    resetCommands();
    this.history.clear();
    this.store.clear();
    this.serverPersistence?.unmount();
    this.nodeManager.unmount();
    this.nodeRenderer.unmount();
    this.desk.unmount();
    if (this.selectManager) {
      this.selectManager.unmount();
    }
    this.linkDraw?.cancel();
    this.linkCut?.destroy();
    this.linksRenderer?.destroy();
    this.links?.unmount();
    this.unsubscribers.forEach((fn) => fn());
    this.unsubscribers = [];
    this.planSubtreeAbortController?.abort();
    this.planSubtreeAbortController = null;
    this.mode.planMode = false;
  }

  setPlanMode(enabled: boolean): void {
    if (this.mode.planMode === enabled) return;
    this.mode.planMode = enabled;
    this.syncPlanModeUrl(enabled);
    this.nodeManager?.rebuildSpatialIndex();
    this.nodeManager?.nodes?.forEach((node) => {
      const visible = isNodeVisibleInMode(node, enabled);
      if (node.vNode) {
        node.vNode.setPlanHidden(!visible);
        if (visible) {
          node.vNode.applyPosition();
          node.vNode.render();
        }
        node.vNode.refreshDeadlineBadge?.();
        node.vNode.refreshDayCount?.();
      }
    });
    this.desk?.viewport?.onPlanModeChanged(enabled);
    if (!enabled) {
      this.nodeManager?.nodes?.forEach((node) => {
        if (
          node.hidden ||
          node.inTrash ||
          node.list?.parentNode ||
          !node.vNode ||
          node.vNode.isPlanHidden ||
          node.vNode.isOffscreen
        ) {
          return;
        }
        if (node.list?.children?.size) {
          node.list.setPositionForChildren();
        } else {
          node.vNode.refreshBodyRect();
          node.vNode.applyPosition();
          this.nodeManager?.spatialIndex?.update(node);
        }
      });
      this.viewportCuller?.scheduleUpdate();
    }
    this.linksRenderer?.scheduleRenderAll();
    if (enabled) {
      void this.loadPlanSubtree();
    } else {
      this.planSubtreeAbortController?.abort();
      this.planSubtreeAbortController = null;
      this.nodeManager?.clearPlanSubtreeNodes();
    }
  }

  async loadPlanSubtree(): Promise<void> {
    const deskId = this.mode.deskId;
    if (!deskId || !this.mode.planMode) return;

    this.planSubtreeAbortController?.abort();
    const controller = new AbortController();
    this.planSubtreeAbortController = controller;

    try {
      const data = await api.loadPlanSubtree(deskId, controller.signal);
      if (
        controller.signal.aborted ||
        !this.mode.planMode ||
        this.mode.deskId !== deskId
      ) {
        return;
      }
      this.nodeManager?.setPlanSubtreeNodes(data);
      this.viewportCuller?.scheduleUpdate();
      this.linksRenderer?.scheduleRenderAll();
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === "AbortError") return;
      console.warn("[PlanSubtree] Ошибка загрузки дочерних дедлайнов:", err);
    }
  }

  togglePlanMode(): void {
    this.setPlanMode(!this.mode.planMode);
  }

  private syncPlanModeUrl(enabled: boolean): void {
    if (typeof window === "undefined") return;
    try {
      const url = new URL(window.location.href);
      if (enabled) {
        url.searchParams.set("mode", "plan");
      } else {
        url.searchParams.delete("mode");
      }
      window.history.replaceState(window.history.state, "", url);
    } catch {}
  }
}

export const core = new Core();
if (typeof globalThis !== "undefined") {
  (globalThis as any).core = core;
}
if (typeof window !== "undefined") {
  (window as any).core = core;
}
