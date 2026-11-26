import html from "./loading.html?raw";
import "./loading.scss";

import { DisposableComponent } from "@/components/base/DisposableComponent";
import { syncStatus, type SyncStatus } from "@/features/core/syncStatus";

export class CLoading extends DisposableComponent {
  private canvas!: HTMLCanvasElement;
  private ctx!: CanvasRenderingContext2D;
  private animId: number | null = null;
  private nodes!: { x: number; y: number; vx: number; vy: number }[];

  private isMini = false;
  private W = 200;
  private H = 200;
  private R = 10;
  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  private showTimer: ReturnType<typeof setTimeout> | null = null;
  private successTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubSyncStatus: (() => void) | null = null;
  private readonly MINI_SHOW_DELAY_MS = 180;
  private readonly SUCCESS_HOLD_MS = 1000;

  init() {
    this.isMini = this.hasAttribute("mini");
    if (this.isMini) {
      this.W = 28;
      this.H = 28;
      this.R = 2.5;
      this.innerHTML = `<canvas class="ani-canvas"></canvas><svg class="sync-success-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
    } else {
      this.innerHTML = html;
    }

    this.canvas = this.querySelector(".ani-canvas") as HTMLCanvasElement;
    const dpr = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    this.canvas.width = Math.round(this.W * dpr);
    this.canvas.height = Math.round(this.H * dpr);

    this.ctx = this.canvas.getContext("2d")!;
    if (dpr !== 1) {
      this.ctx.scale(dpr, dpr);
    }

    const marginX = this.isMini ? 4 : 60;
    const marginY = this.isMini ? 4 : 40;
    const speed = this.isMini ? 0.6 : 1.2;

    this.nodes = [0, 1, 2].map(() => ({
      x: marginX + Math.random() * (this.W - marginX * 2),
      y: marginY + Math.random() * (this.H - marginY * 2),
      vx: (Math.random() - 0.5) * speed,
      vy: (Math.random() - 0.5) * speed,
    }));

    if (this.isMini) {
      this.unsubSyncStatus?.();
      this.unsubSyncStatus = syncStatus.subscribe((status) => {
        this.applyMiniSyncStatus(status);
      });
      this.listen(window, "loader:reset", () => {
        this.cancelMiniShow();
        this.cancelSuccess();
        this.classList.remove("success");
        this.hide();
      });
      this.listen(window, "auth:logout", () => {
        this.cancelMiniShow();
        this.cancelSuccess();
        this.classList.remove("success");
        this.hide();
      });
    }
  }

  private cancelSuccess(): void {
    if (this.successTimer !== null) {
      clearTimeout(this.successTimer);
      this.successTimer = null;
    }
  }

  private showSuccessIndicator(): void {
    this.cancelSuccess();
    this.stop();
    this.classList.add("show", "success");

    this.successTimer = setTimeout(() => {
      this.successTimer = null;
      this.classList.remove("success");
      this.hide();
    }, this.SUCCESS_HOLD_MS);
  }

  private applyMiniSyncStatus(status: SyncStatus): void {
    this.dataset.syncState = status.state;
    this.dataset.pendingCount = String(status.pendingCount ?? 0);

    if (status.state === "saving" || status.state === "syncing") {
      this.cancelSuccess();
      this.classList.remove("success");
      if (this.classList.contains("show")) {
        this.start();
      } else {
        this.scheduleMiniShow();
      }
    } else if (status.state === "synced") {
      const isVisible = this.classList.contains("show");
      this.cancelMiniShow();

      if (isVisible) {
        this.showSuccessIndicator();
      } else {
        this.hide();
      }
    } else {
      this.cancelMiniShow();
      this.cancelSuccess();
      this.classList.remove("success");
      this.hide();
    }
  }

  private scheduleMiniShow(): void {
    if (this.classList.contains("show") || this.showTimer !== null) return;
    this.showTimer = setTimeout(() => {
      this.showTimer = null;
      const current = syncStatus.getStatus();
      if (current.state === "saving" || current.state === "syncing") {
        this.show();
      }
    }, this.MINI_SHOW_DELAY_MS);
  }

  private cancelMiniShow(): void {
    if (this.showTimer !== null) {
      clearTimeout(this.showTimer);
      this.showTimer = null;
    }
  }

  start() {
    if (this.animId !== null) return;
    const step = this.isMini ? 1 : 2;
    const boundMargin = this.isMini ? 2 : 10;
    const lineWidth = this.isMini ? 1.5 : 4;

    const draw = () => {
      this.ctx.clearRect(0, 0, this.W, this.H);

      this.nodes.forEach((n) => {
        n.x += n.vx * step;
        n.y += n.vy * step;
        if (n.x < this.R + boundMargin) {
          n.x = this.R + boundMargin;
          n.vx *= -1;
        }
        if (n.x > this.W - this.R - boundMargin) {
          n.x = this.W - this.R - boundMargin;
          n.vx *= -1;
        }
        if (n.y < this.R + boundMargin) {
          n.y = this.R + boundMargin;
          n.vy *= -1;
        }
        if (n.y > this.H - this.R - boundMargin) {
          n.y = this.H - this.R - boundMargin;
          n.vy *= -1;
        }
      });

      [
        [0, 1],
        [1, 2],
        [0, 2],
      ].forEach(([a, b]) => {
        const nA = this.nodes[a ?? 0];
        const nB = this.nodes[b ?? 0];
        if (!nA || !nB) return;

        this.ctx.beginPath();
        this.ctx.moveTo(nA.x, nA.y);
        this.ctx.lineTo(nB.x, nB.y);
        this.ctx.strokeStyle = "#FFA46B";
        this.ctx.lineWidth = lineWidth;
        this.ctx.stroke();
      });

      this.nodes.forEach((n) => {
        this.ctx.beginPath();
        this.ctx.arc(n.x, n.y, this.R, 0, Math.PI * 2);
        this.ctx.fillStyle = "#FF8F20";
        this.ctx.fill();
      });

      this.animId = requestAnimationFrame(draw);
    };

    draw();
  }

  stop() {
    if (this.animId !== null) {
      cancelAnimationFrame(this.animId);
      this.animId = null;
    }
  }

  destroy() {
    this.cancelMiniShow();
    this.cancelSuccess();
    this.classList.remove("success");
    this.unsubSyncStatus?.();
    this.unsubSyncStatus = null;
    if (this.stopTimer) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    this.stop();
    this.canvas?.remove();
  }

  show() {
    if (this.stopTimer) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    this.classList.add("show");
    if (!this.classList.contains("success")) {
      this.start();
    }
  }

  hide() {
    this.cancelSuccess();
    this.classList.remove("show", "success");
    if (this.stopTimer) {
      clearTimeout(this.stopTimer);
    }
    this.stopTimer = setTimeout(() => {
      if (!this.classList.contains("show")) {
        this.stop();
      }
      this.stopTimer = null;
    }, 200);
  }

  connectedCallback() {
    this.init();
  }

  disconnectedCallback() {
    this.destroy();
    super.disconnectedCallback();
  }
}

customElements.define("c-loading", CLoading);
