import { describe, it, expect } from "vitest";
import {
  extractLIDFromS,
  patchLIDInS,
  extractFlagsFromS,
  patchFlagInS,
  packL,
  unpackL,
  extractParentLIDFromL,
  toDB,
  fromDB,
  S_BITMASKS,
  P_BITMASKS,
  packP,
  unpackP,
} from "@shared/types/INodeDB";
import { LNode_TextEdit } from "../LNode/LNode_TextEdit";
import { LNode_TEClone } from "../LNode/LNode_TEClone";
import { LNode_Page } from "../LNode/LNode_Page";

describe("Битовые маски и упаковка s / L", () => {
  it("extractLIDFromS корректно извлекает 17-битный lID и безопасен к undefined/null", () => {
    expect(extractLIDFromS(undefined)).toBe(0);
    expect(extractLIDFromS(null)).toBe(0);
    expect(extractLIDFromS(0)).toBe(0);
    expect(extractLIDFromS(1)).toBe(1);
    expect(extractLIDFromS(177)).toBe(177);
    expect(extractLIDFromS(131071)).toBe(131071);
    // если установлены старшие флаги, lID не страдает
    const sWithFlags = 177 | (1 << S_BITMASKS.FRAME_BIT) | (1 << S_BITMASKS.HIDDEN_BD_BIT);
    expect(extractLIDFromS(sWithFlags)).toBe(177);
  });

  it("patchLIDInS меняет только биты lID и сохраняет старшие флаги", () => {
    // Начальное значение: lID = 100 + флаги frame и hiddenBD
    let s = patchLIDInS(0, 100);
    s = patchFlagInS(s, "isFrame", true);
    s = patchFlagInS(s, "hiddenBD", true);

    expect(extractLIDFromS(s)).toBe(100);
    expect(extractFlagsFromS(s).isFrame).toBe(true);
    expect(extractFlagsFromS(s).hiddenBD).toBe(true);

    // Меняем lID на максимальный 131071
    const newS = patchLIDInS(s, 131071);
    expect(extractLIDFromS(newS)).toBe(131071);
    expect(extractFlagsFromS(newS).isFrame).toBe(true);
    expect(extractFlagsFromS(newS).hiddenBD).toBe(true);
    expect(newS).toBeGreaterThan(0);
  });

  it("patchFlagInS переключает флаги независимо друг от друга и от lID", () => {
    let s = patchLIDInS(0, 42);

    s = patchFlagInS(s, "isFrame", true);
    expect(extractFlagsFromS(s).isFrame).toBe(true);
    expect(extractLIDFromS(s)).toBe(42);

    s = patchFlagInS(s, "hiddenBD", true);
    expect(extractFlagsFromS(s).hiddenBD).toBe(true);
    expect(extractFlagsFromS(s).isFrame).toBe(true);

    s = patchFlagInS(s, "isListClosed", true);
    expect(extractFlagsFromS(s).isListOpen).toBe(false);

    // Снимаем isFrame
    s = patchFlagInS(s, "isFrame", false);
    expect(extractFlagsFromS(s).isFrame).toBe(false);
    expect(extractFlagsFromS(s).hiddenBD).toBe(true);
    expect(extractFlagsFromS(s).isListOpen).toBe(false);
    expect(extractLIDFromS(s)).toBe(42);
  });

  it("packL и extractParentLIDFromL корректно работают без знакового переполнения", () => {
    const parentLID = 131071; // максимальный 17-битный
    const L = packL(3, 4095, parentLID);
    expect(L).toBeDefined();
    expect(L!).toBeGreaterThan(0);
    expect(extractParentLIDFromL(L)).toBe(parentLID);
  });

  it("toDB и fromDB сохраняют максимальный lID и комбинацию флагов без искажения", () => {
    const node = new LNode_TextEdit();
    node.lID = 131071;
    node.frame.isFrame = true;
    node.hiddenBD = true;
    node.list.isListOpen = false;

    const db = toDB(node);
    expect(db.s).toBeDefined();
    expect(db.s!).toBeGreaterThan(0);
    expect(extractLIDFromS(db.s)).toBe(131071);

    const restored = new LNode_TextEdit();
    fromDB(db, restored);

    expect(restored.lID).toBe(131071);
    expect(restored.frame.isFrame).toBe(true);
    expect(restored.hiddenBD).toBe(true);
    expect(restored.list.isListOpen).toBe(false);
  });

  it("packL и patchLIDInS клампят значения без wrap-around в 0", () => {
    // tab > 7 клампится в 7, а не в 0
    const lTabOverflow = packL(8, 0, 10);
    expect(lTabOverflow! & 0x7).toBe(7);

    // index = 4095 не переполняет 12 бит в 0
    const lIndexOverflow = packL(0, 4095, 10);
    const extractedIdx = ((lIndexOverflow! >>> 3) & 0xfff) - 1;
    expect(extractedIdx).toBe(4094); // clamped 4095 index value

    // parentLID >= 131072 клампится в 131071
    const lParentOverflow = packL(0, 0, 200000);
    expect(extractParentLIDFromL(lParentOverflow)).toBe(131071);

    // patchLIDInS клампит lid >= 131072 в 131071
    const patched = patchLIDInS(0, 150000);
    expect(extractLIDFromS(patched)).toBe(131071);
  });

  it("fromDB сбрасывает lID, isListOpen, isHiddenOpen и out при отсутствии полей в БД", () => {
    const node = new LNode_TextEdit();
    node.lID = 42;
    node.list.isListOpen = false;
    node.list.isHiddenOpen = true;
    node.out = [{ lID: 1, items: [] }];

    // Применяем пустой объект db без s и out
    fromDB({ _id: "test1" }, node);

    expect(node.lID).toBe(0);
    expect(node.list.isListOpen).toBe(true);
    expect(node.list.isHiddenOpen).toBe(false);
    expect(node.out).toEqual([]);
  });

  it("unpackL корректно распаковывает tab, index и 17-битный parentLID", () => {
    const packed = packL(5, 123, 131071);
    const unpacked = unpackL(packed);
    expect(unpacked).toEqual({ tab: 5, index: 123, parentLID: 131071 });
    expect(unpackL(undefined)).toEqual({ tab: 1, index: 0, parentLID: undefined });
  });

  it("toDB и fromDB сохраняют поле A (mainNodeLID), isHiddenOpen и флаги фрейма i/o", () => {
    const clone = new LNode_TEClone();
    clone.lID = 55;
    clone.clones.mainNodeLID = 131071;
    clone.clones.sourceNodeId = "654321654321654321654321";
    clone.list.isHiddenOpen = true;
    clone.frame.isFrame = true;
    clone.frame.isFrameIn = true;

    const db = toDB(clone);
    expect(db.A).toBeGreaterThan(0);
    expect(db.i).toBe(true);
    expect(db.o).toBeNull();

    const restored = new LNode_TEClone();
    fromDB(db, restored);
    expect(restored.lID).toBe(55);
    expect(restored.clones.mainNodeLID).toBe(131071);
    expect(restored.clones.sourceNodeId).toBe("654321654321654321654321");
    expect(restored.list.isHiddenOpen).toBe(true);
    expect(restored.frame.isFrameIn).toBe(true);
    expect(restored.frame.isFrameOut).toBe(false);

    const outFrame = new LNode_TextEdit();
    outFrame.lID = 56;
    outFrame.frame.isFrame = true;
    outFrame.frame.isFrameOut = true;
    const outDb = toDB(outFrame);
    expect(outDb.o).toBe(true);
    expect(outDb.i).toBeNull();
    const restoredOut = new LNode_TextEdit();
    fromDB(outDb, restoredOut);
    expect(restoredOut.frame.isFrameOut).toBe(true);
  });

  it("toDB и fromDB сохраняют поле D (repeatMode + date) и поле P (selectedOutLID + outLimit)", () => {
    const page = new LNode_Page();
    page.type = 4;
    page.lID = 77;
    page.selectedOutLID = 131071;
    page.outLimit = 25;
    page.repeatMode.mode = 1;
    page.repeatMode.date = new Date(2027, 0, 15);

    const db = toDB(page);
    expect(db.P).toBeGreaterThan(0);
    expect(db.D).toBeGreaterThan(0);

    const restored = new LNode_Page();
    fromDB(db, restored);
    expect(restored.selectedOutLID).toBe(131071);
    expect(restored.outLimit).toBe(25);
    expect(restored.repeatMode.mode).toBe(1);
    expect(restored.repeatMode.date).toBeInstanceOf(Date);
    expect(Number.isNaN(restored.repeatMode.date!.getTime())).toBe(false);
  });

  it("packP и unpackP корректно кодируют и декодируют 17-битный selectedOutLID и 8-битный outLimit", () => {
    expect(unpackP(undefined)).toEqual({
      selectedOutLID: 0,
      outLimit: P_BITMASKS.DEFAULT_OUT_LIMIT,
    });
    expect(unpackP(null)).toEqual({
      selectedOutLID: 0,
      outLimit: P_BITMASKS.DEFAULT_OUT_LIMIT,
    });

    // Дефолтные значения (0 и 10) не требуют хранения P (возвращают null)
    expect(packP(0, 10)).toBeNull();
    expect(packP(undefined, undefined)).toBeNull();

    // Граничный outLimit = 0 (кодируется как 1)
    const pZero = packP(0, 0);
    expect(pZero).toBeGreaterThan(0);
    expect(unpackP(pZero)).toEqual({ selectedOutLID: 0, outLimit: 0 });

    // Максимальные значения: selectedOutLID = 131071, outLimit = 254 (без знакового переполнения)
    const pMax = packP(131071, 254);
    expect(pMax).toBeGreaterThan(0);
    expect(unpackP(pMax)).toEqual({ selectedOutLID: 131071, outLimit: 254 });

    // Клампинг переполнения
    const pOverflow = packP(200000, 999);
    expect(unpackP(pOverflow)).toEqual({
      selectedOutLID: 131071,
      outLimit: P_BITMASKS.MAX_OUT_LIMIT,
    });
  });

  it("toDB не сериализует поле out для страницы (T=4)", () => {
    const page = new LNode_Page();
    page.type = 4;
    page.lID = 88;
    page.out = [
      {
        lID: 10,
        t: "OUT",
        totalItems: 3,
        items: [{ lID: 11, t: "Item" }],
      },
    ];

    const db = toDB(page);
    expect("out" in db).toBe(false);
    expect(db.out).toBeUndefined();
  });
});

