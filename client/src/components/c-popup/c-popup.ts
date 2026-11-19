import "./c-popup.scss";

export class CPopup extends HTMLElement {
  targetElement: HTMLElement | null = null;
  private _outsideClickTimer: any = null;
  private _onOutsideClick = (e: PointerEvent) => {
    if (!this.contains(e.target as Node)) this.close();
  };
  onOpen: (owner: any) => void = () => {};
  onClose: (owner: any) => void = () => {};

  open(anchor?: HTMLElement) {
    if (this._outsideClickTimer) {
      clearTimeout(this._outsideClickTimer);
      this._outsideClickTimer = null;
    }
    this.setAttribute("open", "");

    if (!this.parentElement) {
      document.body.appendChild(this);
    }

    if (anchor) {
      const rect = anchor.getBoundingClientRect();
      let y = rect.bottom + 6;
      let x = rect.left;

      if (x + this.offsetWidth > window.innerWidth)
        x = window.innerWidth - this.offsetWidth;
      if (y + this.offsetHeight > window.innerHeight)
        y = window.innerHeight - this.offsetHeight;
      this.style.top = `${y}px`;
      this.style.left = `${x}px`;
    }
    this.onOpen(this.targetElement);

    this._outsideClickTimer = setTimeout(
      () => {
        this._outsideClickTimer = null;
        document.addEventListener("click", this._onOutsideClick);
      },
      0,
    );
  }

  close() {
    if (this._outsideClickTimer) {
      clearTimeout(this._outsideClickTimer);
      this._outsideClickTimer = null;
    }
    this.removeAttribute("open");
    document.removeEventListener("click", this._onOutsideClick);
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
  }
}

customElements.define("c-popup", CPopup);
