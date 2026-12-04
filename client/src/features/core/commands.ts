import type { UICommand } from "./commands/types";
import { core } from "./core";
import { editorCommands } from "./commands/editorCommands";
import { clipboardCommands } from "./commands/clipboardCommands";
import { nodeCreationCommands, nodeActionCommands } from "./commands/nodeCommands";
import { transformCommands, clearLastHiddenNodes } from "./commands/transformCommands";
import { logTextEdit } from "@/features/nodes/textEditDebugLogger";
import { openTrashModal } from "@/components/c-trash-modal";

export type { UICommand };

export const commands: UICommand[] = [
  {
    label: "создать",
    children: [
      ...nodeCreationCommands,
      // Включаем команду Enter как просил пользователь ("чтобы я помнил")
      ...(editorCommands[2] ? [editorCommands[2]] : []),
    ],
  },
  {
    label: "редактирование",
    children: [
      ...nodeActionCommands,
      ...(clipboardCommands[3] ? [clipboardCommands[3]] : []), // создать копию (ctrl+d)
      ...(clipboardCommands[4] ? [clipboardCommands[4]] : []), // создать клона (alt+d)
      { label: "", divider: true },
      ...(editorCommands[0] ? [editorCommands[0]] : []), // Назад
      ...(editorCommands[1] ? [editorCommands[1]] : []), // Вперед
      ...(clipboardCommands[0] ? [clipboardCommands[0]] : []), // Копировать
      ...(clipboardCommands[1] ? [clipboardCommands[1]] : []), // Вырезать
      ...(clipboardCommands[2] ? [clipboardCommands[2]] : []), // Вставить
      { label: "", divider: true },
      ...transformCommands,
    ],
  },
  {
    label: "навигация",
    children: [
      {
        label: "Масштаб",
        children: [
          {
            label: "50%",
            execute: () => (core.desk?.viewport as any)?.setScale?.(0.5),
          },
          {
            label: "100%",
            execute: () => (core.desk?.viewport as any)?.setScale?.(1),
          },
          {
            label: "150%",
            execute: () => (core.desk?.viewport as any)?.setScale?.(1.5),
          },
          {
            label: "200%",
            execute: () => (core.desk?.viewport as any)?.setScale?.(2),
          },
        ],
      },
    ],
  },
  {
    label: "отладка",
    children: [
      {
        label: "скопировать лог",
        description: "Скопировать компактный лог TextEdit и выбранных нод в буфер обмена",
        execute: async () => {
          const allLogs = (typeof window !== "undefined" && window.__textEditLogs) ? window.__textEditLogs : [];
          // Берем последние 80 записей, чтобы не раздувать контекст и токены
          const recentLogs = allLogs.slice(-80);
          const selectedNodes = core.selectManager?.selectedNodes;
          const activeNodes = selectedNodes && selectedNodes.size > 0
            ? Array.from(selectedNodes).map((node) => {
                const title = node.title ? `"${node.title}"` : '""';
                const dom = (node.vNode as any)?.titleEl?.innerText;
                const domPart = dom !== undefined ? ` dom:"${dom}"` : "";
                const editPart = (node as any).isEditMode ? " [EDIT]" : "";
                return `Node #${node.lID ?? "?"} (${node._id ?? "?"}) title:${title}${domPart}${editPart}`;
              })
            : [];

          const activeEl = typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null;
          const sp = core.serverPersistence as any;
          const stateLine = [
            `mode:{textEditing:${core.mode.textEditing},selectedCount:${core.mode.selectedVNodeCount}}`,
            `activeEl:${activeEl ? `${activeEl.tagName}.${activeEl.className || ""}[ce=${activeEl.isContentEditable}]` : "none"}`,
            sp
              ? `persistence:{saving:${Boolean(sp.isSaving)},dirty:${sp.dirtyNodes?.size ?? 0},inFlight:${sp.inFlightDirtyNodes?.size ?? 0},del:${sp.pendingDeleteIds?.size ?? 0},retries:${sp.retryCount ?? 0},err:${sp.lastError ?? "none"},sse:${sp.sseClient?.isConnected ?? "?"}}`
              : "persistence:none",
          ].join(" | ");

          const formattedLogs = recentLogs.map((entry) => {
            const time = entry.time || "";
            const event = entry.event;
            const nid = entry.lID !== undefined ? `#${entry.lID}` : (entry.id ?? "");
            const t = entry.nodeTitle !== undefined ? ` title:"${entry.nodeTitle}"` : "";
            const d = entry.domText !== undefined ? ` dom:"${entry.domText}"` : "";
            const edit = entry.isEditMode ? " [EDIT]" : "";
            let extra = "";
            if (entry.details && Object.keys(entry.details).length > 0) {
              try {
                extra = " " + JSON.stringify(entry.details);
              } catch {}
            }
            const stackPart = entry.stack ? `\n  STACK: ${entry.stack.split("\n").slice(0, 3).join(" -> ")}` : "";
            return `${time} [${event}] ${nid}${t}${d}${edit}${extra}${stackPart}`;
          });

          const summary = [
            `=== LOG DUMP (${new Date().toLocaleTimeString()}, total: ${allLogs.length}, shown: ${recentLogs.length}) ===`,
            `State: ${stateLine}`,
            activeNodes.length > 0 ? `Selected nodes (${activeNodes.length}):\n` + activeNodes.join("\n") : "Selected nodes: none",
            "\nEvents:",
            formattedLogs.length > 0 ? formattedLogs.join("\n") : "No events recorded",
            "=== END ===",
          ].join("\n");

          if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
            try {
              await navigator.clipboard.writeText(summary);
              console.log("[Debug] Компактный лог скопирован в буфер обмена", {
                totalLogs: allLogs.length,
                shownLogs: recentLogs.length,
              });
            } catch (err) {
              console.error("[Debug] Ошибка копирования в буфер обмена:", err);
            }
          } else {
            console.warn("[Debug] navigator.clipboard недоступен");
          }
        },
      },
    ],
  },
  {
    label: "корзина",
    description: "Открыть корзину удалённых нод",
    execute: () => openTrashModal(),
  },
];

function flattenCommands(items: UICommand[]): UICommand[] {
  return items.flatMap((c) => {
    if (c.children && c.children.length > 0) {
      return flattenCommands(c.children);
    }
    return c.execute ? [c] : [];
  });
}

let flatCommands: UICommand[] | null = null;
function getFlatCommands(): UICommand[] {
  if (!flatCommands) {
    flatCommands = flattenCommands(commands);
  }
  return flatCommands;
}

let shortcutMap: Map<string, UICommand> | null = null;
function getShortcutMap(): Map<string, UICommand> {
  if (!shortcutMap) {
    shortcutMap = new Map();
    for (const cmd of getFlatCommands()) {
      if (!cmd.shortcuts) continue;
      for (const sc of cmd.shortcuts) {
        const normalized = sc.toLowerCase().replace(/\b(cmd|meta)\+/g, "ctrl+");
        const existing = shortcutMap.get(normalized);
        if (existing) {
          if (existing !== cmd) {
            console.warn(`[Commands] Дубликат хоткея: ${normalized} для "${cmd.label}" (конфликт с "${existing.label}"). Повторная регистрация пропущена.`);
          }
          continue;
        }
        shortcutMap.set(normalized, cmd);
      }
    }
  }
  return shortcutMap;
}

let isCommandsInited = false;
let commandsAbortController: AbortController | null = null;

export function resetCommands(): void {
  if (commandsAbortController) {
    commandsAbortController.abort();
    commandsAbortController = null;
  }
  clearLastHiddenNodes();
  isCommandsInited = false;
  shortcutMap = null;
  flatCommands = null;
}

export function initCommands(signal?: AbortSignal): () => void {
  if (isCommandsInited) return () => resetCommands();
  if (typeof window === "undefined") return () => {};
  isCommandsInited = true;

  commandsAbortController = new AbortController();
  const activeSignal = signal || commandsAbortController.signal;

  activeSignal.addEventListener("abort", () => {
    isCommandsInited = false;
  });

  const map = getShortcutMap();

  window.addEventListener(
    "keydown",
    (e) => {
      const path = window.location.pathname;
      const isDeskRoute = path.startsWith("/desk/") || path === "/";
      if (!isDeskRoute || !core.desk || !core.nodeManager) return;

      const key = e.code
        .replace("Key", "") // "KeyN" → "N"
        .replace("Digit", "") // "Digit1" → "1"
        .replace("Numpad", "num-")
        .toLowerCase();

      const isCtrlOrMeta = Boolean(e.ctrlKey || e.metaKey);
      const pressed = [
        isCtrlOrMeta && "ctrl",
        e.altKey && "alt",
        e.shiftKey && "shift",
        key,
      ]
        .filter(Boolean)
        .join("+");

      const cmd = map.get(pressed);
      const isEnterKey =
        e.key === "Enter" || e.code === "Enter" || e.code === "NumpadEnter";

      const activeEl = document.activeElement as HTMLElement | null;
      const isNodeTitleEditor = Boolean(
        activeEl &&
          activeEl.closest(".el-title") &&
          (activeEl.isContentEditable ||
            activeEl.closest("[contenteditable='true']")),
      );
      const isFormInput = Boolean(
        activeEl &&
          !isNodeTitleEditor &&
          (activeEl.tagName === "INPUT" ||
            activeEl.tagName === "TEXTAREA" ||
            (activeEl.isContentEditable && !activeEl.closest(".el-title")) ||
            activeEl.closest("input, textarea")),
      );
      const isEditing = Boolean(core.mode.textEditing || isNodeTitleEditor);
      const when = cmd?.when || "canvas";

      if (isEnterKey) {
        const blockedReason = !cmd || !cmd.execute
          ? "no_cmd"
          : isFormInput
            ? "isFormInput"
            : when !== "always" && when === "canvas" && isEditing
              ? "when_canvas_but_editing"
              : when !== "always" && when === "editing" && !isEditing
                ? "when_editing_but_not_editing"
                : null;
        logTextEdit("global:keydown:enter", core.selectManager?.selectedNodes?.values()?.next()?.value, {
          pressed,
          blockedReason,
          isEditing,
          isNodeTitleEditor,
          textEditingMode: core.mode.textEditing,
          activeElTag: activeEl?.tagName,
          activeElClass: activeEl?.className,
          isFormInput,
          cmdFound: Boolean(cmd),
          cmdWhen: cmd?.when,
          selectedCount: core.mode.selectedVNodeCount,
        });
      }

      if (!cmd || !cmd.execute) return;
      if (isFormInput) return;

      if (when !== "always") {
        if (when === "canvas" && isEditing) return;
        if (when === "editing" && !isEditing) return;
      }

      cmd.execute(e);
    },
    { signal: activeSignal },
  );

  return () => resetCommands();
}
