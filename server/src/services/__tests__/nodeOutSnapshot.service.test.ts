import { describe, it, expect, vi, beforeEach } from "vitest";
import mongoose from "mongoose";
import {
  packL,
  patchLIDInS,
  patchFlagInS,
} from "../../../../shared/types/INodeDB";

// Mock mongoose Node model
const createChainableQuery = (resolvedValue: any) => {
  const query: any = {
    select: vi.fn().mockReturnThis(),
    sort: vi.fn().mockReturnThis(),
    lean: vi.fn().mockResolvedValue(resolvedValue),
  };
  return query;
};

vi.mock("../../models/Node", () => {
  return {
    Node: {
      find: vi.fn(),
      findById: vi.fn(),
      updateOne: vi.fn().mockResolvedValue({ acknowledged: true, modifiedCount: 1 }),
    },
  };
});

import { Node } from "../../models/Node";
import { syncPageOutSnapshot } from "../nodeOutSnapshot.service";

describe("nodeOutSnapshot.service: расчёт предков и имени аут-ноды", () => {
  const pageId = new mongoose.Types.ObjectId().toString();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("вычисляет имя аут-ноды и цепочку предков для вложенных узлов", async () => {
    // Структура на странице:
    // 1. Проект (LID=100)
    // 2. Аут-фрейм (LID=200, parent=100, isFrame=true, o=true, title="Аут-фрейм")
    // 3. Подзадача (LID=300, parent=200, title="Задача 1")
    const projectDoc = {
      _id: new mongoose.Types.ObjectId(),
      s: patchLIDInS(0, 100),
      L: packL(0, 0, 0),
      t: "Главный проект",
    };

    const outFrameDoc = {
      _id: new mongoose.Types.ObjectId(),
      s: patchFlagInS(patchLIDInS(0, 200), "isFrame", true),
      L: packL(0, 0, 100),
      t: "Аут-фрейм Задач",
      o: true,
    };

    const taskDoc = {
      _id: new mongoose.Types.ObjectId(),
      s: patchLIDInS(0, 300),
      L: packL(1, 0, 200),
      t: "Реализовать фичу",
    };

    (Node.find as any).mockImplementation((filter: any) => {
      if (filter.o === true) {
        return createChainableQuery([outFrameDoc]);
      }
      return createChainableQuery([projectDoc, outFrameDoc, taskDoc]);
    });

    (Node.findById as any).mockReturnValue(createChainableQuery(null));

    const result = await syncPageOutSnapshot(pageId);

    expect(result).toHaveLength(1);
    const frame = result[0];
    expect(frame.lID).toBe(200);
    expect(frame.t).toBe("Аут-фрейм Задач");
    expect(frame.ancestors).toEqual(["Главный проект"]);

    expect(frame.items).toHaveLength(1);
    const item = frame.items[0];
    expect(item.lID).toBe(300);
    expect(item.t).toBe("Реализовать фичу");
    expect(item.outNodeTitle).toBe("Аут-фрейм Задач");
    expect(item.ancestors).toEqual(["Главный проект", "Аут-фрейм Задач"]);
  });
});
