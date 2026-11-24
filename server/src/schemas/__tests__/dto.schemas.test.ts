import { describe, it, expect } from "vitest";
import {
  saveNodesDtoSchema,
  updateSettingsDtoSchema,
  registerUserDtoSchema,
  quickAddNodeDtoSchema,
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
          },
        ],
      };
      const result = saveNodesDtoSchema.safeParse(input);
      expect(result.success).toBe(true);
    });
  });

  describe("updateSettingsDtoSchema", () => {
    it("принимает валидный homeId и отбрасывает некорректный", () => {
      const valid = {
        settings: { homeId: "654321654321654321654321" },
      };
      expect(updateSettingsDtoSchema.safeParse(valid).success).toBe(true);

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
