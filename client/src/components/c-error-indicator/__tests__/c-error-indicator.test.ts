import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { CErrorIndicator } from "../c-error-indicator";

describe("CErrorIndicator", () => {
  let indicator: CErrorIndicator;

  beforeEach(() => {
    indicator = new CErrorIndicator();
    document.body.appendChild(indicator);
  });

  afterEach(() => {
    indicator.remove();
  });

  it("инициализируется скрытым без ошибок", () => {
    expect(indicator.classList.contains("has-errors")).toBe(false);
  });

  it("отображает индикатор и лог при возникновении ошибки", () => {
    indicator.addError("Тестовая ошибка", "Error at test.ts:1:1");

    expect(indicator.classList.contains("has-errors")).toBe(true);

    const msgEl = indicator.querySelector(".error-item-msg");
    expect(msgEl?.textContent).toBe("Тестовая ошибка");

    const stackEl = indicator.querySelector(".error-item-stack");
    expect(stackEl?.textContent).toBe("Error at test.ts:1:1");
  });

  it("группирует повторяющиеся ошибки", () => {
    indicator.addError("Повтор", "stack1");
    indicator.addError("Повтор", "stack1");

    const countBadge = indicator.querySelector(".error-item-count");
    expect(countBadge?.textContent).toBe("×2");
  });

  it("очищает ошибки и скрывает индикатор по clearErrors", () => {
    indicator.addError("Ошибка 1");
    expect(indicator.classList.contains("has-errors")).toBe(true);

    indicator.clearErrors();
    expect(indicator.classList.contains("has-errors")).toBe(false);
    expect(indicator.querySelectorAll(".error-item").length).toBe(0);
  });
});
