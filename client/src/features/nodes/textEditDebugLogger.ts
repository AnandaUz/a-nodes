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
    __setTextEditLogging?: (on: boolean | null) => void;
  }
}

const MAX_LOGS = 400;
/** localStorage-флаг: "1" — логи включены всегда, "0" — выключены всегда, иначе — только в dev-сборке. */
export const TEXT_EDIT_LOG_FLAG_KEY = "anodes:debug:textEdit";

export function isTextEditLoggingEnabled(): boolean {
  try {
    if (typeof localStorage !== "undefined") {
      const flag = localStorage.getItem(TEXT_EDIT_LOG_FLAG_KEY);
      if (flag === "1") return true;
      if (flag === "0") return false;
    }
    const env = (import.meta as { env?: { DEV?: boolean } }).env;
    return Boolean(env?.DEV);
  } catch {
    return false;
  }
}

/** `true`/`false` — принудительно включить/выключить, `null` — вернуть поведение по умолчанию. */
export function setTextEditLogging(on: boolean | null): void {
  if (typeof localStorage === "undefined") return;
  if (on === null) localStorage.removeItem(TEXT_EDIT_LOG_FLAG_KEY);
  else localStorage.setItem(TEXT_EDIT_LOG_FLAG_KEY, on ? "1" : "0");
}

if (typeof window !== "undefined") {
  window.__setTextEditLogging = setTextEditLogging;
}

export function logTextEdit(
  event: string,
  node: any,
  details?: Record<string, unknown>,
): void {
  if (!isTextEditLoggingEnabled()) return;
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

  if (event.startsWith("node:disappeared") || event.startsWith("node:unmounted") || event.startsWith("node:offscreen") || event.startsWith("node:hidden") || event.startsWith("node:hardDelete")) {
    entry.stack = new Error().stack;
    console.warn(
      `%c[TextEdit:${event}] Нода скрыта/удалена/уведена с экрана!`,
      "background: #ea580c; color: white; font-weight: bold; padding: 2px 6px; border-radius: 4px;",
      {
        lID,
        id,
        event,
        nodeTitle,
        domText,
        details,
        stack: entry.stack,
      },
    );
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

  if (event.startsWith("snapshot:") || event.startsWith("persistence:")) {
    console.log(
      `%c[TextEdit:${event}]%c lID:${lID ?? "?"} id:${id ?? "-"} text:"${nodeTitle ?? ""}"`,
      "background: #0f766e; color: white; font-weight: bold; padding: 1px 5px; border-radius: 3px;",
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
