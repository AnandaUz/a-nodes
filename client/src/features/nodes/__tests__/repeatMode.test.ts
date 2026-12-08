import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { core } from "@/features/core/core";
import { processNodeLinksAndCompatibility } from "@/features/nodes/nodeInstantiate";
import {
  setupTestNodeEnv,
  createTestTextNode,
  type NodeTestEnv,
} from "./nodeTestFactory";

describe("Отложенные задачи (repeatMode)", () => {
  let env: NodeTestEnv;

  beforeEach(() => {
    env = setupTestNodeEnv();
  });

  afterEach(() => {
    env.cleanup();
  });

  it("показывает ноду при наступлении даты (mode = 0), сохраняет date и оставляет индикатор .ind-repeat", () => {
    const node = createTestTextNode({ title: "Разовая отложенная задача" });
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const expectedDate = new Date(
      yesterday.getFullYear(),
      yesterday.getMonth(),
      yesterday.getDate(),
    );

    node.repeatMode.mode = 0;
    node.repeatMode.date = expectedDate;
    node.hiddenBD = true;
    node.hidden = true;

    const normalized = processNodeLinksAndCompatibility(
      node,
      core.nodeManager,
      true,
    );

    node.repeatMode.refreshIndicator();

    expect(normalized).toBe(true);
    expect(node.hiddenBD).toBe(false);
    expect(node.hidden).toBe(false);
    expect(node.repeatMode.date).not.toBeNull();
    expect(node.repeatMode.date?.getTime()).toBe(expectedDate.getTime());
    expect(node.vNode?.body.querySelector(".ind-repeat")).not.toBeNull();
  });

  it("показывает ноду при наступлении даты (mode > 0), сохраняет date и оставляет индикатор .ind-repeat", () => {
    const node = createTestTextNode({ title: "Повторяющаяся задача" });
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const expectedDate = new Date(
      yesterday.getFullYear(),
      yesterday.getMonth(),
      yesterday.getDate(),
    );

    node.repeatMode.mode = 1;
    node.repeatMode.date = expectedDate;
    node.hiddenBD = true;
    node.hidden = true;

    const normalized = processNodeLinksAndCompatibility(
      node,
      core.nodeManager,
      true,
    );

    node.repeatMode.refreshIndicator();

    expect(normalized).toBe(true);
    expect(node.hiddenBD).toBe(false);
    expect(node.hidden).toBe(false);
    expect(node.repeatMode.date).not.toBeNull();
    expect(node.repeatMode.date?.getTime()).toBe(expectedDate.getTime());
    expect(node.vNode?.body.querySelector(".ind-repeat")).not.toBeNull();
  });

  it("не показывает ноду раньше наступления даты показа", () => {
    const node = createTestTextNode({ title: "Будущая задача" });
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const expectedDate = new Date(
      tomorrow.getFullYear(),
      tomorrow.getMonth(),
      tomorrow.getDate(),
    );

    node.repeatMode.mode = 0;
    node.repeatMode.date = expectedDate;
    node.hiddenBD = true;
    node.hidden = true;

    const normalized = processNodeLinksAndCompatibility(
      node,
      core.nodeManager,
      true,
    );

    expect(normalized).toBe(false);
    expect(node.hiddenBD).toBe(true);
    expect(node.hidden).toBe(true);
    expect(node.repeatMode.date?.getTime()).toBe(expectedDate.getTime());
  });
});
