import "./c-error-indicator.scss";
import { DisposableComponent } from "@/components/base/DisposableComponent";
import { escapeHtml } from "@/features/core/escapeHtml";

export interface TrackedError {
  id: number;
  time: string;
  message: string;
  stack?: string | undefined;
  count: number;
}

export class CErrorIndicator extends DisposableComponent {
  private errors: TrackedError[] = [];
  private nextId = 1;
  private origConsoleError: ((...args: any[]) => void) | null = null;

  connectedCallback() {
    this.classList.add("c-error-indicator");
    this.render();

    this.listen(window, "error", this.handleWindowError);
    this.listen(window, "unhandledrejection", this.handleUnhandledRejection);
    this.interceptConsoleError();
  }

  disconnectedCallback() {
    this.restoreConsoleError();
    super.disconnectedCallback();
  }

  private interceptConsoleError() {
    if (typeof console === "undefined" || this.origConsoleError) return;
    this.origConsoleError = console.error;
    console.error = (...args: any[]) => {
      this.origConsoleError?.apply(console, args);
      try {
        const msg = args
          .map((arg) => (arg instanceof Error ? arg.message : typeof arg === "object" ? JSON.stringify(arg) : String(arg)))
          .join(" ");
        const stack = args.find((arg) => arg instanceof Error)?.stack;
        this.addError(msg, stack);
      } catch {
        // Защита от рекурсивных ошибок при форматировании
      }
    };
  }

  private restoreConsoleError() {
    if (this.origConsoleError) {
      console.error = this.origConsoleError;
      this.origConsoleError = null;
    }
  }

  private handleWindowError = (event: ErrorEvent) => {
    const message = event.message || (event.error?.message ?? "Неизвестная ошибка");
    const stack =
      event.error?.stack ||
      (event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : undefined);
    this.addError(message, stack);
  };

  private handleUnhandledRejection = (event: PromiseRejectionEvent) => {
    let message = "Unhandled Promise Rejection";
    let stack: string | undefined;

    if (event.reason instanceof Error) {
      message = event.reason.message || event.reason.name;
      stack = event.reason.stack;
    } else if (typeof event.reason === "string") {
      message = event.reason;
    } else if (event.reason) {
      try {
        message = JSON.stringify(event.reason);
      } catch {
        message = String(event.reason);
      }
    }

    this.addError(message, stack);
  };

  public addError(message: string, stack?: string): void {
    const cleanMsg = (message || "Unknown error").trim();
    if (!cleanMsg) return;

    const now = new Date();
    const time = `${now.getHours().toString().padStart(2, "0")}:${now
      .getMinutes()
      .toString()
      .padStart(2, "0")}:${now.getSeconds().toString().padStart(2, "0")}`;

    const last = this.errors[this.errors.length - 1];
    if (last && last.message === cleanMsg && last.stack === stack) {
      last.count += 1;
      last.time = time;
    } else {
      this.errors.push({
        id: this.nextId++,
        time,
        message: cleanMsg,
        stack,
        count: 1,
      });
      if (this.errors.length > 50) {
        this.errors.shift();
      }
    }

    this.updateView();
  }

  public clearErrors(): void {
    this.errors = [];
    this.updateView();
  }

  private render() {
    this.innerHTML = `
      <div class="error-trigger" title="Лог ошибок" tabindex="0">
        <svg viewBox="0 0 24 24">
          <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path>
          <line x1="12" y1="9" x2="12" y2="13"></line>
          <line x1="12" y1="17" x2="12.01" y2="17"></line>
        </svg>
        <span class="error-badge" style="display: none;">0</span>
      </div>
      <div class="error-popover">
        <div class="error-header">
          <span class="error-title">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
              <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path>
              <line x1="12" y1="9" x2="12" y2="13"></line>
              <line x1="12" y1="17" x2="12.01" y2="17"></line>
            </svg>
            Ошибки (<span class="error-count-text">0</span>)
          </span>
          <div class="error-actions">
            <button type="button" class="btn-copy">Копировать</button>
            <button type="button" class="btn-clear">Очистить</button>
          </div>
        </div>
        <div class="error-list"></div>
      </div>
    `;

    const btnClear = this.querySelector(".btn-clear");
    if (btnClear) {
      this.listen(btnClear, "click", (e) => {
        e.stopPropagation();
        this.clearErrors();
      });
    }

    const btnCopy = this.querySelector(".btn-copy") as HTMLButtonElement | null;
    if (btnCopy) {
      this.listen(btnCopy, "click", (e) => {
        e.stopPropagation();
        this.copyLog(btnCopy);
      });
    }
  }

  private copyLog(btnCopy: HTMLButtonElement) {
    const text = this.errors
      .map(
        (err) =>
          `[${err.time}]${err.count > 1 ? ` (x${err.count})` : ""}: ${err.message}${
            err.stack ? `\nStack:\n${err.stack}` : ""
          }`,
      )
      .join("\n\n---\n\n");

    navigator.clipboard?.writeText(text).then(() => {
      const orig = btnCopy.textContent;
      btnCopy.textContent = "Скопировано!";
      btnCopy.classList.add("copied");
      setTimeout(() => {
        btnCopy.textContent = orig;
        btnCopy.classList.remove("copied");
      }, 1500);
    });
  }

  private updateView() {
    const totalCount = this.errors.reduce((acc, curr) => acc + curr.count, 0);
    const list = this.querySelector(".error-list");

    if (totalCount === 0) {
      this.classList.remove("has-errors");
      if (list) list.innerHTML = "";
      return;
    }

    this.classList.add("has-errors");

    const badge = this.querySelector(".error-badge") as HTMLElement | null;
    if (badge) {
      badge.textContent = totalCount > 99 ? "99+" : String(totalCount);
      badge.style.display = totalCount > 1 ? "block" : "none";
    }

    const countText = this.querySelector(".error-count-text");
    if (countText) {
      countText.textContent = String(totalCount);
    }

    if (list) {
      list.innerHTML = this.errors
        .slice()
        .reverse()
        .map(
          (err) => `
          <div class="error-item">
            <div class="error-item-meta">
              <span>${escapeHtml(err.time)}</span>
              ${
                err.count > 1
                  ? `<span class="error-item-count">×${err.count}</span>`
                  : ""
              }
            </div>
            <div class="error-item-msg">${escapeHtml(err.message)}</div>
            ${
              err.stack
                ? `<div class="error-item-stack">${escapeHtml(err.stack)}</div>`
                : ""
            }
          </div>
        `,
        )
        .join("");
    }
  }
}

customElements.define("c-error-indicator", CErrorIndicator);
