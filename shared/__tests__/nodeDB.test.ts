import { describe, it, expect } from "vitest";
import {
  daysFromStartDay,
  packL,
  unpackL,
  extractParentLIDFromL,
  extractLIDFromS,
  patchLIDInS,
} from "../types/INodeDB";

describe("Контракт календарных дат и упаковки битовых масок (2.2)", () => {
  describe("daysFromStartDay (календарные даты в UTC)", () => {
    it("сохраняет и восстанавливает точную календарную дату без сдвига таймзон", () => {
      const originalDate = new Date(Date.UTC(2026, 10, 19)); // 19 ноября 2026 UTC
      const days = daysFromStartDay.getDays(originalDate);

      expect(days).toBeDefined();
      expect(days).toBeGreaterThan(0);

      const restoredDate = daysFromStartDay.getDate(days);
      expect(restoredDate).toBeDefined();
      expect(restoredDate?.getUTCFullYear()).toBe(2026);
      expect(restoredDate?.getUTCMonth()).toBe(10);
      expect(restoredDate?.getUTCDate()).toBe(19);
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
});
