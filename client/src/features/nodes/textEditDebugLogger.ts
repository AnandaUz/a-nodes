export interface TextEditLogEntry {
  time: string;
  timestamp: number;
  event: string;
  lID?: number | undefined;
  id?: string | undefined;
  isEditMode?: boolean | undefined;
  nodeTitle?: string | undefined;
  domText?: string | undefined;
  details?: Record<string, unknown> | undefined;
  stack?: string | undefined;
}

declare global {
  interface Window {
    __textEditLogs?: TextEditLogEntry[];
  }
}

const MAX_LOGS = 200;

export function logTextEdit(
  event: string,
  node: any,
  details?: Record<string, unknown>,
): void {
  const domText = node?.vNode?.titleEl?.innerText;
  const nodeTitle = node?.title;
  const isEditMode = node?.isEditMode;
  const lID = node?.lID;
  const id = node?._id;

  const entry: TextEditLogEntry = {
    time: new Date().toLocaleTimeString() + "." + String(Date.now() % 1000).padStart(3, "0"),
    timestamp: Date.now(),
    event,
    lID,
    id,
    isEditMode,
    nodeTitle,
    domText,
    details,
  };

  if (typeof window !== "undefined") {
    if (!window.__textEditLogs) {
      window.__textEditLogs = [];
    }
    window.__textEditLogs.push(entry);
    if (window.__textEditLogs.length > MAX_LOGS) {
      window.__textEditLogs.shift();
    }
  }

  // Обнаружение потери текста: если был не пустой текст, а стал пустым (и это не штатное удаление пользователем)
  const prevText = details?.prevText as string | undefined;
  const currentText = details?.currentText as string | undefined;
  const inputType = details?.inputType as string | undefined;
  const isUserDelete = typeof inputType === "string" && inputType.startsWith("delete");
  const wasNonEmpty = (prevText && prevText.trim().length > 0) || (details?.hadText === true);
  const isNowEmpty = currentText !== undefined && currentText.trim().length === 0;

  if (wasNonEmpty && isNowEmpty && !isUserDelete) {
    entry.stack = new Error().stack;
    console.error(
      `%c[TextEdit:LOST_TEXT] Текст внезапно обнулился в событии "${event}"!`,
      "background: #dc2626; color: white; font-weight: bold; padding: 2px 6px; border-radius: 4px;",
      {
        lID,
        id,
        event,
        prevText,
        currentText,
        nodeTitle,
        domText,
        details,
        stack: entry.stack,
      },
    );
    if (typeof window !== "undefined" && window.__textEditLogs) {
      console.table(window.__textEditLogs.slice(-15));
    }
    return;
  }

  if (event.startsWith("enter:")) {
    console.log(
      `%c[TextEdit:${event}]%c lID:${lID ?? "?"} id:${id ?? "-"} text:"${nodeTitle ?? ""}" dom:"${domText ?? ""}"`,
      "background: #7c3aed; color: white; font-weight: bold; padding: 1px 5px; border-radius: 3px;",
      "color: inherit;",
      details ?? "",
    );
    return;
  }

  console.log(
    `%c[TextEdit:${event}]%c lID:${lID ?? "?"} id:${id ?? "-"} text:"${nodeTitle ?? ""}" dom:"${domText ?? ""}"`,
    "color: #2563eb; font-weight: bold;",
    "color: inherit;",
    details ?? "",
  );
}
