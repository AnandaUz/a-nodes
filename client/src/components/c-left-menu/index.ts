import { CLeftMenu } from "./c-left-menu";

export const COMPONENT_TAG = "c-left-menu";

if (!customElements.get(COMPONENT_TAG)) {
  customElements.define(COMPONENT_TAG, CLeftMenu);
}

export { CLeftMenu };
