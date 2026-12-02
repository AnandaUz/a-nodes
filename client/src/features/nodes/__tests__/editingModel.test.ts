import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { core } from "@/features/core/core";
import {
  setupTestNodeEnv,
  createTestTextNode,
  type NodeTestEnv,
} from "./nodeTestFactory";
import { applyIncomingState } from "../incomingStateApplier";
import { applyServerState, isStaleServerState } from "../applyServerState";
import { canTransitionTextEdit, TextEditStateMachine } from "../textEditState";
import { NODE_FIELD_OWNERSHIP, rulesToKeepLocal } from "../fieldOwnership";
import {
  assertInvariant,
  clearInvariantViolations,
  getInvariantViolations,
  setInvariantMode,
} from "../devInvariants";
import {
  isTextEditLoggingEnabled,
  setTextEditLogging,
} from "../textEditDebugLogger";
import { packL, type INodeDB } from "@shared/types/INodeDB";

function serverDoc(
  node: { type: number },
  parentLID: number,
  patch: Partial<INodeDB>,
): INodeDB {
  return {
    _id: "srv-1",
    T: node.type,
    x: null as unknown as number,
    y: null as unknown as number,
    L: packL(0, 0, parentLID),
    ...patch,
  } as INodeDB;
}

/** Детерминированный генератор псевдослучайных чисел (mulberry32). */
function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("Модель владения полями (fieldOwnership)", () => {
  const base = {
    isEditing: false,
    preserveTitle: false,
    isListMember: false,
    serverHasNoPosition: false,
    hadLocalLID: true,
    serverLIDMissing: false,
  };

  it("в таблице описаны все клиентские и вычисляемые поля", () => {
    expect(NODE_FIELD_OWNERSHIP.map((r) => r.field).sort()).toEqual([
      "lID",
      "title",
      "x",
      "y",
    ]);
  });

  it("вне edit-режима title принадлежит серверу, в edit-режиме — клиенту", () => {
    expect(rulesToKeepLocal(base)).not.toContain("title");
    expect(rulesToKeepLocal({ ...base, isEditing: true })).toContain("title");
    expect(rulesToKeepLocal({ ...base, preserveTitle: true })).toContain("title");
  });

  it("x/y ребёнка списка вычисляются клиентом при пустой позиции на сервере", () => {
    const keep = rulesToKeepLocal({
      ...base,
      isListMember: true,
      serverHasNoPosition: true,
    });
    expect(keep).toEqual(expect.arrayContaining(["x", "y"]));
    expect(rulesToKeepLocal({ ...base, serverHasNoPosition: true })).not.toContain("x");
  });
});

describe("Версионирование: устаревшее серверное состояние отбрасывается", () => {
  it("isStaleServerState сравнивает v сервера с baseV клиента", () => {
    expect(isStaleServerState({ baseV: 5 }, { v: 4 })).toBe(true);
    expect(isStaleServerState({ baseV: 5 }, { v: 5 })).toBe(false);
    expect(isStaleServerState({ baseV: 5 }, { v: 6 })).toBe(false);
    expect(isStaleServerState({}, { v: 1 })).toBe(false);
    expect(isStaleServerState({ baseV: 5 }, {})).toBe(false);
  });
});

describe("Конечный автомат редактирования", () => {
  it("допускает только idle → editing → committing → idle", () => {
    expect(canTransitionTextEdit("idle", "editing")).toBe(true);
    expect(canTransitionTextEdit("editing", "committing")).toBe(true);
    expect(canTransitionTextEdit("committing", "idle")).toBe(true);
    expect(canTransitionTextEdit("idle", "committing")).toBe(false);
    expect(canTransitionTextEdit("editing", "idle")).toBe(false);
    expect(canTransitionTextEdit("committing", "editing")).toBe(false);
  });

  it("недопустимый переход игнорируется, onChange вызывается один раз на переход", () => {
    const onChange = vi.fn();
    const sm = new TextEditStateMachine(onChange);
    expect(sm.transition("committing")).toBe(false);
    expect(sm.transition("editing")).toBe(true);
    expect(sm.transition("editing")).toBe(false);
    expect(sm.isEditing).toBe(true);
    expect(sm.transition("committing")).toBe(true);
    expect(sm.isEditing).toBe(false);
    expect(sm.transition("idle")).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(3);
  });
});

describe("Флаг логирования textEdit", () => {
  afterEach(() => setTextEditLogging(null));

  it("localStorage-флаг имеет приоритет над режимом сборки", () => {
    setTextEditLogging(false);
    expect(isTextEditLoggingEnabled()).toBe(false);
    setTextEditLogging(true);
    expect(isTextEditLoggingEnabled()).toBe(true);
    setTextEditLogging(null);
    expect(typeof isTextEditLoggingEnabled()).toBe("boolean");
  });
});

describe("Рантайм-инварианты", () => {
  afterEach(() => {
    setInvariantMode("log");
    clearInvariantViolations();
  });

  it("в режиме throw нарушение инварианта бросает ошибку, в режиме log — копится", () => {
    setInvariantMode("throw");
    expect(() => assertInvariant(false, "demo", undefined, { a: 1 })).toThrow(/demo/);
    expect(() => assertInvariant(true, "ok")).not.toThrow();

    setInvariantMode("log");
    clearInvariantViolations();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    assertInvariant(false, "demo2");
    spy.mockRestore();
    expect(getInvariantViolations().map((v) => v.name)).toContain("demo2");
  });
});

describe("Гонки: сохранение и SSE во время ввода", () => {
  let env: NodeTestEnv;

  beforeEach(() => {
    env = setupTestNodeEnv();
    setInvariantMode("throw");
  });

  afterEach(() => {
    setInvariantMode("log");
    env.cleanup();
  });

  function makeChild() {
    const parent = createTestTextNode({ x: 100, y: 100, title: "Родитель" });
    const child = createTestTextNode({
      x: 100,
      y: 135,
      title: "",
      parent,
      tab: 0,
      index: 0,
    });
    parent.list.setPositionForChildren();
    child.baseV = 1;
    child.v = 1;
    return { parent, child };
  }

  it("SSE-дельта во время ввода откладывается и не затирает набираемый текст", () => {
    const { parent, child } = makeChild();
    child.turnOn_EditTitleMode();
    child.title = "печатаю";

    const result = applyIncomingState(
      child,
      serverDoc(child, parent.lID ?? 0, { t: "", v: 2 }),
      { source: "sse", isProtected: child.isEditMode },
    );

    expect(result).toBe("postponed");
    expect(child.title).toBe("печатаю");
    expect(child.pendingRemoteUpdate?.v).toBe(2);
    child.turnOff_EditTitleMode();
  });

  it("в pending остаётся самое новое состояние независимо от порядка прихода (SSE v3 → ответ сохранения v2)", () => {
    const { parent, child } = makeChild();
    child.isEditMode = true;

    applyIncomingState(child, serverDoc(child, parent.lID ?? 0, { t: "C", v: 3 }), {
      source: "sse",
      isProtected: true,
    });
    applyIncomingState(child, serverDoc(child, parent.lID ?? 0, { t: "B", v: 2 }), {
      source: "saveResponse",
      isProtected: true,
    });

    expect(child.pendingRemoteUpdate?.v).toBe(3);
    expect(child.pendingRemoteUpdate?.t).toBe("C");
  });

  it("устаревшая дельта после более нового состояния отбрасывается без изменения ноды", () => {
    const { parent, child } = makeChild();
    child.title = "актуальный";

    applyIncomingState(child, serverDoc(child, parent.lID ?? 0, { t: "v5", v: 5 }), {
      source: "sse",
      isProtected: false,
      apply: { manager: core.nodeManager },
    });
    expect(child.baseV).toBe(5);
    expect(child.title).toBe("v5");

    const stale = applyIncomingState(
      child,
      serverDoc(child, parent.lID ?? 0, { t: "v3", v: 3 }),
      { source: "sse", isProtected: false, apply: { manager: core.nodeManager } },
    );

    expect(stale).toBe("stale");
    expect(child.title).toBe("v5");
    expect(child.baseV).toBe(5);
  });

  it("применённое состояние сбрасывает более старый pending", () => {
    const { parent, child } = makeChild();
    child.pendingRemoteUpdate = serverDoc(child, parent.lID ?? 0, { t: "old", v: 2 }) as any;

    applyIncomingState(child, serverDoc(child, parent.lID ?? 0, { t: "new", v: 4 }), {
      source: "saveResponse",
      isProtected: false,
      apply: { manager: core.nodeManager },
    });

    expect(child.pendingRemoteUpdate).toBeUndefined();
    expect(child.title).toBe("new");
  });
});

describe("Сценарные тесты (property-based): случайные последовательности против модели", () => {
  let env: NodeTestEnv;

  beforeEach(() => {
    env = setupTestNodeEnv();
    setInvariantMode("throw");
  });

  afterEach(() => {
    setInvariantMode("log");
    env.cleanup();
  });

  type Op = "input" | "sse" | "saveResponse" | "blur" | "focus" | "staleSse";

  const OPS: Op[] = ["input", "sse", "saveResponse", "blur", "focus", "staleSse"];

  for (let seed = 1; seed <= 25; seed++) {
    it(`seed ${seed}: lID неизменен, текст ввода не теряется, позиция не в (0,0), baseV не убывает`, () => {
      const rng = createRng(seed);
      const parent = createTestTextNode({ x: 300, y: 200, title: "Родитель" });
      const child = createTestTextNode({
        x: 300,
        y: 235,
        title: "старт",
        parent,
        tab: 0,
        index: 0,
      });
      parent.list.setPositionForChildren();
      child.baseV = 1;
      child.v = 1;

      const originalLID = child.lID;
      let serverV = 1;
      let typed = child.title ?? "";
      let lastBaseV = child.baseV ?? 0;

      for (let step = 0; step < 40; step++) {
        const op = OPS[Math.floor(rng() * OPS.length)]!;

        if (op === "focus" && !child.isEditMode) {
          child.turnOn_EditTitleMode();
          typed = child.title ?? "";
        } else if (op === "blur" && child.isEditMode) {
          child.turnOff_EditTitleMode();
        } else if (op === "input") {
          if (!child.isEditMode) child.turnOn_EditTitleMode();
          typed = `текст-${step}`;
          child.title = typed;
        } else if (op === "sse" || op === "saveResponse") {
          serverV += 1;
          applyIncomingState(
            child,
            serverDoc(child, parent.lID ?? 0, { t: `сервер-${serverV}`, v: serverV }),
            {
              source: op === "sse" ? "sse" : "saveResponse",
              isProtected: child.isEditMode,
              apply: { manager: core.nodeManager },
            },
          );
        } else if (op === "staleSse") {
          const before = child.title;
          const result = applyIncomingState(
            child,
            serverDoc(child, parent.lID ?? 0, { t: "ДАВНО УСТАРЕЛО", v: 0 }),
            {
              source: "sse",
              isProtected: child.isEditMode,
              apply: { manager: core.nodeManager },
            },
          );
          if (result !== "postponed") {
            expect(child.title).toBe(before);
          }
        }

        // Инварианты модели на каждом шаге
        expect(child.lID).toBe(originalLID);
        if (child.isEditMode) {
          expect(child.title).toBe(typed);
        }
        expect(child.baseV ?? 0).toBeGreaterThanOrEqual(lastBaseV);
        lastBaseV = child.baseV ?? 0;
        expect(!(child.x === 0 && child.y === 0)).toBe(true);
      }
    });
  }
});

describe("applyServerState: ошибка владения не затирает локальные поля", () => {
  let env: NodeTestEnv;
  beforeEach(() => {
    env = setupTestNodeEnv();
  });
  afterEach(() => env.cleanup());

  it("гидратация нового состояния без родителя берёт позицию с сервера", () => {
    const node = createTestTextNode({ x: 10, y: 10, title: "a" });
    node.baseV = 1;
    applyServerState(node, { _id: "x", T: node.type, t: "b", x: 50, y: 60, v: 2 } as any, {
      isEditMode: false,
    });
    expect(node.x).toBe(50);
    expect(node.y).toBe(60);
    expect(node.title).toBe("b");
  });
});
