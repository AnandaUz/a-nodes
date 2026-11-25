import "./c-popup.scss";
import { DisposableComponent } from "@/components/base/DisposableComponent";

export class CPopup extends DisposableComponent {
  targetElement: HTMLElement | null = null;
  private _outsideClickTimer: any = null;
  private _outsideClickRemover: (() => void) | null = null;
  private _onOutsideClick = (e: PointerEvent) => {
    if (!this.contains(e.target as Node)) this.close();
  };
  onOpen: (owner: any) => void = () => {};
  onClose: (owner: any) => void = () => {};

  open(anchor?: HTMLElement | { x: number; y: number }) {
    if (this._outsideClickTimer) {
      clearTimeout(this._outsideClickTimer);
      this._outsideClickTimer = null;
    }
    this._outsideClickRemover?.();
    this._outsideClickRemover = null;

    this.setAttribute("open", "");

    if (!this.parentElement) {
      document.body.appendChild(this);
    }

    if (anchor) {
      let x = 0;
      let y = 0;
      if ("x" in anchor && "y" in anchor) {
        x = anchor.x;
        y = anchor.y;
      } else {
        const rect = (anchor as HTMLElement).getBoundingClientRect();
        y = rect.bottom + 6;
        x = rect.left;
      }

      const w = this.offsetWidth || 140;
      const h = this.offsetHeight || 36;

      if (typeof window !== "undefined") {
        if (x + w > window.innerWidth)
          x = Math.max(0, window.innerWidth - w - 8);
        if (y + h > window.innerHeight)
          y = Math.max(0, window.innerHeight - h - 8);
      }
      this.style.top = `${y}px`;
      this.style.left = `${x}px`;
    }
    this.onOpen(this.targetElement);

    this._outsideClickTimer = setTimeout(
      () => {
        this._outsideClickTimer = null;
        const rmPointer = this.listen(
          document,
          "pointerdown",
          this._onOutsideClick as EventListener,
        );
        const rmClick = this.listen(
          document,
          "click",
          this._onOutsideClick as EventListener,
        );
        const rmKey = this.listen(document, "keydown", ((e: KeyboardEvent) => {
          if (e.key === "Escape") this.close();
        }) as EventListener);
        this._outsideClickRemover = () => {
          rmPointer();
          rmClick();
          rmKey();
        };
      },
      0,
    );
  }

  close() {
    if (this._outsideClickTimer) {
      clearTimeout(this._outsideClickTimer);
      this._outsideClickTimer = null;
    }
    this._outsideClickRemover?.();
    this._outsideClickRemover = null;
    this.removeAttribute("open");
    this.onClose(this.targetElement);
  }

  toggle(anchor?: HTMLElement, targetElement: any = null) {
    if (targetElement) {
      this.targetElement = targetElement;
    }
    this.hasAttribute("open") ? this.close() : this.open(anchor);
  }
  connectedCallback() {
    this.classList.add("c-popup");
  }
  disconnectedCallback() {
    this.close();
    super.disconnectedCallback();
  }
}

customElements.define("c-popup", CPopup);
