import { describe, it, expect } from "vitest";
import { mergeText3Way } from "../textMerge3Way";

describe("mergeText3Way (трёхсторонний построчный/абзацный merge)", () => {
  it("объединяет непересекающиеся правки разных абзацев с двух устройств без потерь", () => {
    const base = [
      "Заголовок заметки",
      "",
      "Первый абзац: исходный текст.",
      "",
      "Второй абзац: исходный текст.",
      "",
      "Третий абзац: исходный текст.",
    ].join("\n");

    const server = [
      "Заголовок заметки",
      "",
      "Первый абзац: отредактировано на устройстве A.",
      "",
      "Второй абзац: исходный текст.",
      "",
      "Третий абзац: исходный текст.",
    ].join("\n");

    const client = [
      "Заголовок заметки",
      "",
      "Первый абзац: исходный текст.",
      "",
      "Второй абзац: исходный текст.",
      "",
      "Третий абзац: дополнено на устройстве B.",
    ].join("\n");

    const result = mergeText3Way(base, server, client);

    expect(result.hasConflict).toBe(false);
    expect(result.merged).toBe(
      [
        "Заголовок заметки",
        "",
        "Первый абзац: отредактировано на устройстве A.",
        "",
        "Второй абзац: исходный текст.",
        "",
        "Третий абзац: дополнено на устройстве B.",
      ].join("\n"),
    );
  });

  it("быстро возвращает изменения клиента, если сервер не менялся (base === server)", () => {
    const base = "строка 1\nстрока 2";
    const result = mergeText3Way(base, base, "строка 1\nстрока 2 изменена");
    expect(result.hasConflict).toBe(false);
    expect(result.merged).toBe("строка 1\nстрока 2 изменена");
  });

  it("быстро возвращает изменения сервера, если клиент не менялся (base === client)", () => {
    const base = "строка 1\nстрока 2";
    const result = mergeText3Way(base, "строка 1 изменена\nстрока 2", base);
    expect(result.hasConflict).toBe(false);
    expect(result.merged).toBe("строка 1 изменена\nстрока 2");
  });

  it("сохраняет оба дописанных абзаца при одновременном добавлении в конец заметки", () => {
    const base = "Начало заметки";
    const server = "Начало заметки\nАбзац с устройства A";
    const client = "Начало заметки\nАбзац с устройства B";

    const result = mergeText3Way(base, server, client);
    expect(result.hasConflict).toBe(false);
    expect(result.merged).toBe(
      "Начало заметки\nАбзац с устройства A\nАбзац с устройства B",
    );
  });

  it("при конфликте в одной строке выбирает клиентский вариант, сохраняя непересекающиеся правки", () => {
    const base = "строка 1\nразделитель\nстрока 2\nстрока 3";
    const server = "строка 1 (сервер)\nразделитель\nстрока 2 (сервер)\nстрока 3";
    const client = "строка 1 (клиент)\nразделитель\nстрока 2\nстрока 3 (клиент)";

    const result = mergeText3Way(base, server, client);
    expect(result.hasConflict).toBe(true);
    expect(result.merged).toBe(
      "строка 1 (клиент)\nразделитель\nстрока 2 (сервер)\nстрока 3 (клиент)",
    );
  });

  it("корректно объединяет удаление строк в одном месте и добавление в другом", () => {
    const base = "A\nB\nC\nD\nE";
    const server = "A\nC\nD\nE"; // удалили B
    const client = "A\nB\nC\nD\nE\nF"; // добавили F

    const result = mergeText3Way(base, server, client);
    expect(result.hasConflict).toBe(false);
    expect(result.merged).toBe("A\nC\nD\nE\nF");
  });
});
