import { describe, it, expect } from "vitest";
import {
  daysFromStartDay,
  packL,
  unpackL,
  extractParentLIDFromL,
  extractLIDFromS,
  patchLIDInS,
  patchFlagInS,
  mergePackedS,
  computeDirtyFieldGroups,
  toDB,
  fromDB,
  toDBWithDirtyFields,
  toDBPatch,
  S_BITMASKS,
  type INodeDB,
  type ILNode,
} from "../types/INodeDB";

describe("Контракт календарных дат и упаковки битовых масок (2.2)", () => {
  describe("daysFromStartDay (календарные даты в UTC)", () => {
    it("сохраняет и восстанавливает точную календарную дату без сдвига таймзон", () => {
      const originalDate = new Date(2026, 10, 19);
      const days = daysFromStartDay.getDays(originalDate);

      expect(days).toBeDefined();
      expect(days).toBeGreaterThan(0);

      const restoredDate = daysFromStartDay.getDate(days);
      expect(restoredDate).toBeDefined();
      expect(restoredDate?.getFullYear()).toBe(2026);
      expect(restoredDate?.getMonth()).toBe(10);
      expect(restoredDate?.getDate()).toBe(19);
    });

    it("возвращает null/undefined для невалидных дат или неположительных дней", () => {
      expect(daysFromStartDay.getDays(null)).toBeUndefined();
      expect(daysFromStartDay.getDays(undefined)).toBeUndefined();
      expect(daysFromStartDay.getDays(new Date("invalid"))).toBeUndefined();

      expect(daysFromStartDay.getDate(0)).toBeNull();
      expect(daysFromStartDay.getDate(-5)).toBeNull();
      expect(daysFromStartDay.getDate(undefined)).toBeNull();
    });
  });

  describe("packL / unpackL", () => {
    it("корректно упаковывает и распаковывает tab, index и parentLID", () => {
      const tab = 3;
      const index = 42;
      const parentLID = 1050;

      const packed = packL(tab, index, parentLID);
      expect(packed).toBeDefined();

      const unpacked = unpackL(packed);
      expect(unpacked.tab).toBe(tab);
      expect(unpacked.index).toBe(index);
      expect(unpacked.parentLID).toBe(parentLID);
    });

    it("клампит tab, index и parentLID в пределы масок и предотвращает переполнение", () => {
      // TAB max 7, INDEX max 4095 (4094 as raw index - 1), PARENT_LID max 131071
      const packedOverflow = packL(999, 99999, 999999);
      expect(packedOverflow).toBeDefined();

      const unpacked = unpackL(packedOverflow);
      expect(unpacked.tab).toBe(7); // clamped to 7
      expect(unpacked.index).toBe(4094); // clamped to 4095 - 1
      expect(unpacked.parentLID).toBe(131071); // clamped to 131071
    });

    it("extractParentLIDFromL извлекает тот же parentLID, что и unpackL", () => {
      const packed = packL(2, 5, 777);
      expect(extractParentLIDFromL(packed)).toBe(777);
      expect(unpackL(packed).parentLID).toBe(777);
    });
  });

  describe("LID в S маске", () => {
    it("patchLIDInS и extractLIDFromS работают в пределах 17 бит", () => {
      const s = patchLIDInS(0, 12345);
      expect(extractLIDFromS(s)).toBe(12345);

      const sOverflow = patchLIDInS(0, 999999);
      expect(extractLIDFromS(sOverflow)).toBe(131071);
    });
  });

  describe("Побитовый merge поля s (mergePackedS)", () => {
    it("слияние независимых параллельных флагов клиентов A и B", () => {
      const baseLid = 100;
      const baseS = patchLIDInS(0, baseLid);

      // Клиент A закрывает список (isListClosed)
      const clientAS = patchFlagInS(baseS, "isListClosed", true);
      // Клиент B прячет ноду (hiddenBD)
      const clientBS = patchFlagInS(baseS, "hiddenBD", true);

      // Слияние: сервер уже принял правку клиента B (serverS = clientBS), приходит клиент A с baseS
      const merged = mergePackedS(clientBS, clientAS, baseS);
      expect(merged).not.toBeNull();
      const finalVal = merged ?? 0;

      expect(extractLIDFromS(finalVal)).toBe(baseLid);
      expect((finalVal & (1 << S_BITMASKS.LIST_CLOSED_BIT)) !== 0).toBe(true);
      expect((finalVal & (1 << S_BITMASKS.HIDDEN_BD_BIT)) !== 0).toBe(true);
      expect((finalVal & (1 << S_BITMASKS.FRAME_BIT)) !== 0).toBe(false);
    });

    it("при смене lID клиентом A и смене флага клиентом B сохраняется новый lID и изменённый флаг", () => {
      const baseLid = 50;
      const baseS = patchLIDInS(0, baseLid);

      // Клиент A переназначает lID на 77
      const clientAS = patchLIDInS(baseS, 77);
      // Клиент B выставляет isFrame
      const clientBS = patchFlagInS(baseS, "isFrame", true);

      const merged = mergePackedS(clientBS, clientAS, baseS);
      expect(merged).not.toBeNull();
      const finalVal = merged ?? 0;

      expect(extractLIDFromS(finalVal)).toBe(77);
      expect((finalVal & (1 << S_BITMASKS.FRAME_BIT)) !== 0).toBe(true);
    });

    it("сохраняет неизменённые поля сервера, если клиент не трогал их относительно baseS", () => {
      const baseS = patchFlagInS(patchLIDInS(0, 10), "hiddenBD", false);
      // Сервер между делом получил скрытие ноды
      const serverS = patchFlagInS(baseS, "hiddenBD", true);
      // Клиент только поменял lID, не меняя флаг HIDDEN_BD
      const clientS = patchLIDInS(baseS, 20);

      const merged = mergePackedS(serverS, clientS, baseS);
      expect(merged).not.toBeNull();
      const finalVal = merged ?? 0;

      expect(extractLIDFromS(finalVal)).toBe(20);
      expect((finalVal & (1 << S_BITMASKS.HIDDEN_BD_BIT)) !== 0).toBe(true);
    });

    it("корректно обрабатывает граничные значения: бит 21 (isHiddenOpen), max lID (131071) и >>> 0", () => {
      const baseS = 0;
      const clientS = patchFlagInS(
        patchLIDInS(0, 131071),
        "isHiddenOpen",
        true,
      );
      const serverS = 0;

      const merged = mergePackedS(serverS, clientS, baseS);
      expect(merged).not.toBeNull();
      const finalVal = merged ?? 0;

      expect(extractLIDFromS(finalVal)).toBe(131071);
      expect((finalVal & (1 << S_BITMASKS.HIDDEN_OPEN_BIT)) !== 0).toBe(true);
      expect(finalVal).toBeGreaterThanOrEqual(0);
      expect(finalVal >>> 0).toBe(finalVal);
    });

    it("возвращает null если результирующий s равен 0", () => {
      expect(mergePackedS(null, null, null)).toBeNull();
      expect(mergePackedS(0, 0, 0)).toBeNull();
    });
  });

  describe("Гранулярный расчет dirtyFields и фиксация baseS", () => {
    it("computeDirtyFieldGroups изолированно определяет изменения по группам", () => {
      const base: INodeDB = {
        _id: "node-1",
        t: "Hello",
        x: 10,
        y: 20,
        s: 100,
        D: 5,
        P: 2,
        i: false,
        o: false,
        inTrash: false,
      };

      // Только sFlags
      expect(computeDirtyFieldGroups(base, { ...base, s: 200 })).toEqual([
        "sFlags",
      ]);

      // Только repeat (D)
      expect(computeDirtyFieldGroups(base, { ...base, D: 6 })).toEqual([
        "repeat",
      ]);

      // Только pageSettings (P)
      expect(computeDirtyFieldGroups(base, { ...base, P: 3 })).toEqual([
        "pageSettings",
      ]);

      // Только io (i/o)
      expect(computeDirtyFieldGroups(base, { ...base, i: true })).toEqual([
        "io",
      ]);
      expect(computeDirtyFieldGroups(base, { ...base, o: true })).toEqual([
        "io",
      ]);

      // Только flags (inTrash)
      expect(computeDirtyFieldGroups(base, { ...base, inTrash: true })).toEqual(
        ["flags"],
      );

      // Несколько независимых изменений
      const multiChanged = computeDirtyFieldGroups(base, {
        ...base,
        t: "Changed",
        s: 500,
        x: 15,
      });
      expect(multiChanged).toContain("text");
      expect(multiChanged).toContain("pos");
      expect(multiChanged).toContain("sFlags");
      expect(multiChanged).not.toContain("structure");
    });

    it("toDBWithDirtyFields выставляет snap.baseS строго при отличии в s", () => {
      const mockNode: ILNode = {
        _id: "node-test",
        type: 0,
        t: "test node",
        x: 0,
        y: 0,
        lID: 105,
        frame: {
          isFrame: false,
          parents: new Set(),
          pack: () => null,
        },
        repeatMode: { mode: 0, day: 0 },
        clones: { clones: [] },
        list: { tab: 0, index: 0, isListOpen: true, isHiddenOpen: false },
        lastSyncedSnapshot: {
          _id: "node-test",
          s: 105,
        },
      } as unknown as ILNode;

      // Когда s в lastSyncedSnapshot отличается от текущего snap.s (например snap.s станет 105, а baseline был 99)
      if (mockNode.lastSyncedSnapshot) {
        mockNode.lastSyncedSnapshot.s = 99;
      }
      const snapChanged = toDBWithDirtyFields(mockNode);
      expect(snapChanged.baseS).toBe(99);

      // Когда s совпадает
      if (mockNode.lastSyncedSnapshot) {
        mockNode.lastSyncedSnapshot.s = snapChanged.s ?? null;
      }
      const snapSame = toDBWithDirtyFields(mockNode);
      expect(snapSame.baseS).toBeUndefined();
    });

    it("сериализует deadline, planY и planReroute в toDB/fromDB и корректно читает старые ноды", () => {
      const node = {
        _id: "node-plan",
        userId: "u1",
        pageId: "p1",
        inTrash: false,
        lastUpdate: undefined,
        type: 0,
        x: 10,
        y: 20,
        lID: 12,
        repeatMode: { mode: 0, date: null },
        deadline: "2026-12-20",
        planY: 140,
        planReroute: true,
      } as unknown as ILNode;

      const db = toDB(node);
      expect(db.deadline).toBe("2026-12-20");
      expect(db.planY).toBe(140);
      expect(db.planReroute).toBe(true);

      const restored = {
        _id: "",
        userId: undefined,
        pageId: undefined,
        inTrash: undefined,
        lastUpdate: undefined,
        type: 0,
        x: 0,
        y: 0,
        repeatMode: { mode: 0, date: null },
      } as unknown as ILNode;

      fromDB(db, restored);
      expect(restored.deadline).toBe("2026-12-20");
      expect(restored.planY).toBe(140);
      expect(restored.planReroute).toBe(true);

      // Старая нода без полей планирования
      fromDB({ _id: "old-node", T: 0, t: "old" }, restored);
      expect(restored.deadline).toBeNull();
      expect(restored.planY).toBe(0);
      expect(restored.planReroute).toBe(false);
    });

    it("computeDirtyFieldGroups фиксирует изменения deadline и plan независимо", () => {
      const base: INodeDB = {
        _id: "n1",
        t: "Task",
        deadline: null,
        planY: null,
        planReroute: null,
      };

      expect(
        computeDirtyFieldGroups(base, { ...base, deadline: "2026-12-25" }),
      ).toEqual(["deadline"]);

      expect(computeDirtyFieldGroups(base, { ...base, planY: 80 })).toEqual([
        "plan",
      ]);

      expect(
        computeDirtyFieldGroups(base, { ...base, planReroute: true }),
      ).toEqual(["plan"]);
    });

    it("toDBPatch формирует минимальный патч без неизменённого текста и связей и полный снимок для новых/восстанавливаемых нод", () => {
      const bigText = "A".repeat(50 * 1024);
      const links = [{ t: 12, c: "#ff0000" }];
      const node = {
        _id: "node-patch-1",
        pageId: "page-1",
        type: 1,
        title: bigText,
        x: 10,
        y: 20,
        v: 3,
        baseV: 3,
        lID: 5,
        deadline: "2026-12-30",
        dayCount: 2,
        links: { toDB: () => links },
        frame: { isFrame: false, parents: new Set(), pack: () => null },
        repeatMode: { mode: 0, date: null },
        list: { tab: 0, index: 0, isListOpen: true, isHiddenOpen: false },
      } as unknown as ILNode;

      // Новая нода без lastSyncedSnapshot -> полный снимок
      const fullForNew = toDBPatch(node);
      expect(fullForNew.t).toBe(bigText);
      expect(fullForNew.K).toEqual(links);
      expect(fullForNew.dirtyFields).toBeUndefined();

      // Зафиксируем базовый снимок и сдвинем координаты
      node.lastSyncedSnapshot = toDB(node);
      node.x = 250;
      node.y = 350;

      const posPatch = toDBPatch(node);
      expect(posPatch._id).toBe("node-patch-1");
      expect(posPatch.pI).toBe("page-1");
      expect(posPatch.v).toBe(3);
      expect(posPatch.baseV).toBe(3);
      expect(posPatch.dirtyFields).toEqual(["pos"]);
      expect(posPatch.x).toBe(250);
      expect(posPatch.y).toBe(350);
      expect("t" in posPatch).toBe(false);
      expect("K" in posPatch).toBe(false);
      expect("L" in posPatch).toBe(false);
      expect("s" in posPatch).toBe(false);

      // Очистка дедлайна -> null для полей группы deadline
      node.lastSyncedSnapshot = toDB(node);
      node.deadline = null;
      node.dayCount = 0;

      const deadlinePatch = toDBPatch(node);
      expect(deadlinePatch.dirtyFields).toEqual(["deadline"]);
      expect(deadlinePatch.deadline).toBeNull();
      expect(deadlinePatch.dayCount).toBeNull();
      expect("t" in deadlinePatch).toBe(false);

      // Холостой сейв без изменений -> пустой dirtyFields
      node.lastSyncedSnapshot = toDB(node);
      const emptyPatch = toDBPatch(node);
      expect(emptyPatch.dirtyFields).toEqual([]);
      expect("x" in emptyPatch).toBe(false);
      expect("t" in emptyPatch).toBe(false);

      // Восстановление из корзины -> полный снимок
      node.pendingRestore = true;
      const restoreSnap = toDBPatch(node);
      expect(restoreSnap.restore).toBe(true);
      expect(restoreSnap.t).toBe(bigText);
    });
  });
});
