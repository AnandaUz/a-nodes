import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { core } from "@/features/core/core";
import { packL, type INodeDB } from "@shared/types/INodeDB";
import {
  setupTestNodeEnv,
  createTestTextNode,
  type NodeTestEnv,
} from "./nodeTestFactory";
import { applyServerState } from "../applyServerState";

describe("applyServerState — инварианты патча живой ноды", () => {
  let env: NodeTestEnv;

  beforeEach(() => {
    env = setupTestNodeEnv();
  });

  afterEach(() => {
    env.cleanup();
  });

  it("в edit-режиме сохраняет lID, позицию и title ребёнка списка при x/y = null и вызывает setPositionForChildren ровно один раз", () => {
    const parent = createTestTextNode({ x: 200, y: 150, title: "Родитель" });
    const child = createTestTextNode({
      x: 200,
      y: 185,
      title: "Локальный ввод",
      parent,
      tab: 0,
      index: 0,
    });
    const originalLID = child.lID;
    parent.list.setPositionForChildren();
    const expectedX = child.x;
    const expectedY = child.y;

    child.isEditMode = true;
    const spy = vi.spyOn(parent.list, "setPositionForChildren");

    const serverData: INodeDB = {
      _id: "srv-child-1",
      T: child.type,
      t: "Старый текст с сервера",
      x: null as unknown as number,
      y: null as unknown as number,
      L: packL(0, 0, parent.lID ?? 0),
      v: 3,
    };

    applyServerState(child, serverData, { manager: core.nodeManager });

    expect(child.lID).toBe(originalLID);
    expect(child.title).toBe("Локальный ввод");
    expect(child.x).toBe(expectedX);
    expect(child.y).toBe(expectedY);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("вне edit-режима обновляет title с сервера, сохраняет lID и пересчитывает позицию ребёнка списка один раз", () => {
    const parent = createTestTextNode({ x: 300, y: 120, title: "Родитель" });
    const child = createTestTextNode({
      x: 300,
      y: 155,
      title: "Старый локальный текст",
      parent,
      tab: 0,
      index: 0,
    });
    const originalLID = child.lID;
    parent.list.setPositionForChildren();
    const expectedX = child.x;
    const expectedY = child.y;

    child.isEditMode = false;
    const spy = vi.spyOn(parent.list, "setPositionForChildren");

    const serverData: INodeDB = {
      _id: "srv-child-2",
      T: child.type,
      t: "Обновлённый текст с сервера",
      x: null as unknown as number,
      y: null as unknown as number,
      L: packL(0, 0, parent.lID ?? 0),
      v: 4,
    };

    applyServerState(child, serverData, { manager: core.nodeManager });

    expect(child.lID).toBe(originalLID);
    expect(child.title).toBe("Обновлённый текст с сервера");
    expect(child.x).toBe(expectedX);
    expect(child.y).toBe(expectedY);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
