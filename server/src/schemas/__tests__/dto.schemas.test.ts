import { describe, it, expect } from "vitest";
import {
  saveNodesDtoSchema,
  updateSettingsDtoSchema,
  registerUserDtoSchema,
  quickAddNodeDtoSchema,
  deleteNodesDtoSchema,
} from "../dto.schemas";

describe("DTO Валидация (Zod)", () => {
  describe("saveNodesDtoSchema", () => {
    it("успешно валидирует корректные ноды и округляет x/y до целых чисел", () => {
      const validObjectId = "654321654321654321654321";
      const input = {
        nodes: [
          {
            _id: validObjectId,
            x: 123.456,
            y: 987.654,
            t: "Test node",
            T: 1,
          },
        ],
      };

      const result = saveNodesDtoSchema.safeParse(input);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.nodes[0].x).toBe(123);
        expect(result.data.nodes[0].y).toBe(988);
      }
    });

    it("отклоняет невалидные координаты NaN и Infinity", () => {
      const inputNaN = {
        nodes: [{ x: NaN, y: 10 }],
      };
      expect(saveNodesDtoSchema.safeParse(inputNaN).success).toBe(false);

      const inputInf = {
        nodes: [{ x: 10, y: Infinity }],
      };
      expect(saveNodesDtoSchema.safeParse(inputInf).success).toBe(false);
    });

    it("отклоняет пустой массив нод", () => {
      const input = { nodes: [] };
      const result = saveNodesDtoSchema.safeParse(input);
      expect(result.success).toBe(false);
    });

    it("отклоняет батч, превышающий 2000 нод", () => {
      const nodes = Array.from({ length: 2001 }, () => ({ t: "Node" }));
      const result = saveNodesDtoSchema.safeParse({ nodes });
      expect(result.success).toBe(false);
    });

    it("отклоняет невалидный ObjectId в _id", () => {
      const input = {
        nodes: [{ _id: "not-an-object-id", t: "Test" }],
      };
      const result = saveNodesDtoSchema.safeParse(input);
      expect(result.success).toBe(false);
    });

    it("принимает ноды с пустыми _id, массивом f и булевыми флагами i/o", () => {
      const input = {
        nodes: [
          {
            _id: "",
            pI: "",
            c: null,
            f: [100, 200],
            i: true,
            o: null,
            t: "New Frame Node",
            v: null,
            baseV: null,
            restore: null,
          },
        ],
      };
      const result = saveNodesDtoSchema.safeParse(input);
      expect(result.success).toBe(true);
    });

    it("отклоняет отрицательные и превышающие uint32 значения упакованных полей s, L, A, P, D", () => {
      expect(saveNodesDtoSchema.safeParse({ nodes: [{ s: -1 }] }).success).toBe(false);
      expect(saveNodesDtoSchema.safeParse({ nodes: [{ L: 0x100000000 }] }).success).toBe(false);
      expect(saveNodesDtoSchema.safeParse({ nodes: [{ A: -5 }] }).success).toBe(false);
      expect(saveNodesDtoSchema.safeParse({ nodes: [{ P: 0x100000001 }] }).success).toBe(false);
      expect(saveNodesDtoSchema.safeParse({ nodes: [{ D: -10 }] }).success).toBe(false);
      expect(
        saveNodesDtoSchema.safeParse({
          nodes: [{ s: 0, L: 0xffffffff, A: 123, P: 456, D: 789 }],
        }).success,
      ).toBe(true);
    });

    it("валидирует dirtyFields и отбрасывает неизвестные поля без passthrough", () => {
      const parsed = saveNodesDtoSchema.safeParse({
        nodes: [
          {
            t: "Node",
            dirtyFields: ["text", "pos"],
            unknownField: "should-be-stripped",
          },
        ],
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.nodes[0].dirtyFields).toEqual(["text", "pos"]);
        expect("unknownField" in parsed.data.nodes[0]).toBe(false);
      }

      const invalidDirty = saveNodesDtoSchema.safeParse({
        nodes: [{ t: "Node", dirtyFields: ["invalid_group"] }],
      });
      expect(invalidDirty.success).toBe(false);
    });

    it("валидирует поля планирования deadline, planY, planReroute и группы dirtyFields", () => {
      const valid = saveNodesDtoSchema.safeParse({
        nodes: [
          {
            deadline: "2026-12-15",
            planY: 120.7,
            planReroute: true,
            dirtyFields: ["deadline", "plan"],
          },
        ],
      });
      expect(valid.success).toBe(true);
      if (valid.success) {
        expect(valid.data.nodes[0].deadline).toBe("2026-12-15");
        expect(valid.data.nodes[0].planY).toBe(121);
        expect(valid.data.nodes[0].planReroute).toBe(true);
      }

      const cleared = saveNodesDtoSchema.safeParse({
        nodes: [{ deadline: null, planY: null, planReroute: null }],
      });
      expect(cleared.success).toBe(true);

      const invalidDate = saveNodesDtoSchema.safeParse({
        nodes: [{ deadline: "15.12.2026" }],
      });
      expect(invalidDate.success).toBe(false);
    });

    it("отклоняет некорректные типы в exData и принимает валидные поля", () => {
      const valid = saveNodesDtoSchema.safeParse({
        nodes: [
          {
            exData: {
              ownerNodesIds: ["654321654321654321654321"],
              bgColor: "#ff0000",
              tColor: "#ffffff",
              repeatMode: "daily",
              repeatDay: "2026-12-19T10:00:00.000Z",
              url: "https://example.com/path",
              h: "H1",
              hh: 24,
              shape: "rect",
            },
          },
        ],
      });
      expect(valid.success).toBe(true);

      expect(
        saveNodesDtoSchema.safeParse({
          nodes: [{ exData: { hh: "abc" } }],
        }).success,
      ).toBe(false);

      expect(
        saveNodesDtoSchema.safeParse({
          nodes: [{ exData: { ownerNodesIds: ["not-an-object-id"] } }],
        }).success,
      ).toBe(false);

      expect(
        saveNodesDtoSchema.safeParse({
          nodes: [{ exData: { url: "https://example.com/" + "a".repeat(4100) } }],
        }).success,
      ).toBe(false);

      expect(
        saveNodesDtoSchema.safeParse({
          nodes: [{ exData: { repeatDay: "not-a-valid-date" } }],
        }).success,
      ).toBe(false);
    });

    it("нормализует одиночное число в f к массиву uint32 и отклоняет невалидные значения f", () => {
      const singleNum = saveNodesDtoSchema.safeParse({
        nodes: [{ f: 42 }],
      });
      expect(singleNum.success).toBe(true);
      if (singleNum.success) {
        expect(singleNum.data.nodes[0].f).toEqual([42]);
      }

      const nullVal = saveNodesDtoSchema.safeParse({
        nodes: [{ f: null }],
      });
      expect(nullVal.success).toBe(true);
      if (nullVal.success) {
        expect(nullVal.data.nodes[0].f).toBeNull();
      }

      expect(
        saveNodesDtoSchema.safeParse({ nodes: [{ f: [-1] }] }).success,
      ).toBe(false);
      expect(
        saveNodesDtoSchema.safeParse({ nodes: [{ f: [0x100000000] }] }).success,
      ).toBe(false);
      expect(
        saveNodesDtoSchema.safeParse({
          nodes: [{ f: Array.from({ length: 65 }, (_, i) => i) }],
        }).success,
      ).toBe(false);
    });
  });

  describe("deleteNodesDtoSchema", () => {
    it("валидирует список ObjectId и отклоняет пустой или > 1000 элементов", () => {
      const validId = "654321654321654321654321";
      expect(deleteNodesDtoSchema.safeParse({ ids: [validId] }).success).toBe(true);
      expect(deleteNodesDtoSchema.safeParse({ ids: [] }).success).toBe(false);
      expect(deleteNodesDtoSchema.safeParse({ ids: ["bad-id"] }).success).toBe(false);
      expect(
        deleteNodesDtoSchema.safeParse({
          ids: Array.from({ length: 1001 }, () => validId),
        }).success,
      ).toBe(false);
    });
  });

  describe("updateSettingsDtoSchema", () => {
    it("принимает валидный homeId, отбрасывает некорректный и срезает неизвестные поля", () => {
      const valid = {
        settings: { homeId: "654321654321654321654321", extra: "nope" },
      };
      const parsed = updateSettingsDtoSchema.safeParse(valid);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect("extra" in parsed.data.settings).toBe(false);
      }

      const invalid = {
        settings: { homeId: "123" },
      };
      expect(updateSettingsDtoSchema.safeParse(invalid).success).toBe(false);
    });
  });

  describe("registerUserDtoSchema", () => {
    it("требует имя длиной не менее 2 символов", () => {
      expect(registerUserDtoSchema.safeParse({ name: "A" }).success).toBe(false);
      expect(registerUserDtoSchema.safeParse({ name: "  " }).success).toBe(false);
      expect(registerUserDtoSchema.safeParse({ name: "Al" }).success).toBe(true);
    });
  });

  describe("quickAddNodeDtoSchema", () => {
    it("принимает строку или объект с текстом", () => {
      expect(quickAddNodeDtoSchema.safeParse("Купить молоко").success).toBe(true);
      expect(quickAddNodeDtoSchema.safeParse({ text: "Сделать задачу" }).success).toBe(true);
      expect(quickAddNodeDtoSchema.safeParse({ t: "Короткий текст" }).success).toBe(true);
      expect(quickAddNodeDtoSchema.safeParse("").success).toBe(false);
      expect(quickAddNodeDtoSchema.safeParse({ text: "   " }).success).toBe(false);
    });
  });
});
