import { describe, it, expect } from "vitest";
import { LNode } from "../LNode";
import { History } from "@/features/core/history";
import {
  SetDeadlineCommand,
  createSetDeadlineCommand,
  MovePlanCoordsCommand,
  createMovePlanCoordsCommand,
} from "@/features/core/commands/planCommands";
import { toDB, fromDB } from "@shared/types/INodeDB";

describe("Модель дедлайнов и координат !стрПлан (Блок 1)", () => {
  it("сериализует deadline, planY и planReroute туда-обратно через toDB/fromDB", () => {
    const node = new LNode();
    node._id = "n-1";
    node.setDeadline("2026-12-18", false);
    node.setPlanY(240, false);
    node.planReroute = true;

    const db = toDB(node);
    expect(db.deadline).toBe("2026-12-18");
    expect(db.planY).toBe(240);
    expect(db.planReroute).toBe(true);

    const restored = new LNode();
    fromDB(db, restored);
    expect(restored.deadline).toBe("2026-12-18");
    expect(restored.planY).toBe(240);
    expect(restored.planReroute).toBe(true);
  });

  it("сохраняет planY при очистке дедлайна", () => {
    const node = new LNode();
    node.setPlanCoords("2026-12-18", 320, false);
    expect(node.deadline).toBe("2026-12-18");
    expect(node.planY).toBe(320);

    node.clearDeadline(false);
    expect(node.deadline).toBeNull();
    expect(node.planY).toBe(320);

    // Повторное назначение дедлайна использует сохранённый planY
    node.setDeadline("2026-12-22", false);
    expect(node.deadline).toBe("2026-12-22");
    expect(node.planY).toBe(320);
  });

  it("поддерживает undo/redo для SetDeadlineCommand и пакетного изменения (BatchCommand)", () => {
    const history = new History();
    const n1 = new LNode();
    const n2 = new LNode();
    n1.setPlanCoords("2026-12-10", 150, false);
    n2.setPlanY(90, false);

    const cmd = createSetDeadlineCommand([n1, n2], "2026-12-25");
    expect(cmd).not.toBeNull();
    history.execute(cmd!);

    expect(n1.deadline).toBe("2026-12-25");
    expect(n2.deadline).toBe("2026-12-25");
    expect(n1.planY).toBe(150);
    expect(n2.planY).toBe(90);

    history.undo();
    expect(n1.deadline).toBe("2026-12-10");
    expect(n2.deadline).toBeNull();
    expect(n1.planY).toBe(150);
    expect(n2.planY).toBe(90);

    history.redo();
    expect(n1.deadline).toBe("2026-12-25");
    expect(n2.deadline).toBe("2026-12-25");

    // Очистка дедлайна через SetDeadlineCommand не сбрасывает planY
    const clearCmd = new SetDeadlineCommand(n1, null);
    history.execute(clearCmd);
    expect(n1.deadline).toBeNull();
    expect(n1.planY).toBe(150);

    history.undo();
    expect(n1.deadline).toBe("2026-12-25");
    expect(n1.planY).toBe(150);
  });

  it("поддерживает undo/redo для MovePlanCoordsCommand и группового перемещения на !стрПлан", () => {
    const history = new History();
    const n1 = new LNode();
    const n2 = new LNode();
    n1.setPlanCoords("2026-12-10", 40, false);
    n2.setPlanCoords("2026-12-11", 80, false);

    const singleCmd = new MovePlanCoordsCommand(n1, "2026-12-14", 160);
    history.execute(singleCmd);
    expect(n1.deadline).toBe("2026-12-14");
    expect(n1.planY).toBe(160);

    history.undo();
    expect(n1.deadline).toBe("2026-12-10");
    expect(n1.planY).toBe(40);

    history.redo();
    expect(n1.deadline).toBe("2026-12-14");
    expect(n1.planY).toBe(160);

    const batchCmd = createMovePlanCoordsCommand([
      { node: n1, nextDeadline: "2026-12-16", nextPlanY: 200 },
      { node: n2, nextDeadline: "2026-12-17", nextPlanY: 240 },
    ]);
    expect(batchCmd).not.toBeNull();
    history.execute(batchCmd!);
    expect(n1.deadline).toBe("2026-12-16");
    expect(n1.planY).toBe(200);
    expect(n2.deadline).toBe("2026-12-17");
    expect(n2.planY).toBe(240);

    history.undo();
    expect(n1.deadline).toBe("2026-12-14");
    expect(n1.planY).toBe(160);
    expect(n2.deadline).toBe("2026-12-11");
    expect(n2.planY).toBe(80);
  });
});
