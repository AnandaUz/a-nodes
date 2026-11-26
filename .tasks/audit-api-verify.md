# Пакет `audit-api-verify`: Валидация API, обработка ошибок, клиентский logout и CI

**Цель:** Закрыть P1-риски валидации, утечки ошибок в HTTP-ответах, двойного `logout()` и поломки `npm run verify` на чистом клоне (источник: [01-errors.md](file:///a:/a-node_2.0/notes/audits/2026-11-26/01-errors.md)).  
**Done:** Все пункты выполнены и проверены тестами, `npm run verify` возвращает код `0`, решённые пункты удалены из `notes/audits/2026-11-26/01-errors.md` и `04-agent-opt.md`.

## Чек-лист

- [x] `[P1][S]` **Подключить Zod-валидацию `DELETE /nodes/` и усилить проверку упакованных полей / `since`**:
  - Подключить `validateBody(deleteNodesDtoSchema)` к `router.delete("/")` в [node.routes.ts](file:///a:/a-node_2.0/server/src/routes/node.routes.ts#L41).
  - Ограничить `s`, `L`, `A`, `P`, `D` диапазоном uint32 (`min(0).max(0xffffffff)`) в [dto.schemas.ts](file:///a:/a-node_2.0/server/src/schemas/dto.schemas.ts#L30-L34) и обновить тесты в `dto.schemas.test.ts`.
  - В [node.controller.ts](file:///a:/a-node_2.0/server/src/controllers/node.controller.ts#L24) возвращать `400` при невалидной дате `since` (`isNaN(since.getTime())`).
- [x] `[P1][S]` **Убрать утечку `error` в ответах и вернуть `403` на CORS**:
  - В [user.controller.ts](file:///a:/a-node_2.0/server/src/controllers/user.controller.ts#L22-L24) (также L57, L124) убрать сырой `error` из JSON-ответа (логировать на сервере и отдавать безопасное сообщение).
  - В [index.ts](file:///a:/a-node_2.0/server/src/index.ts#L41) присваивать ошибке CORS `status = 403` (чтобы не возвращался `500` и не засорялся `console.error`).
- [x] `[P1][S]` **Убрать двойной обработчик `logout()`**: удалить дублирующий `addEventListener("click")` на `#logout-btn` в [header.ts](file:///a:/a-node_2.0/client/src/components/header.ts#L98-L102) (обработчик уже реализован в [c-user-menu.ts](file:///a:/a-node_2.0/client/src/components/c-user-menu/c-user-menu.ts#L61-L69)).
- [x] `[P1][S]` **Вернуть `check-agent-rules.ts` под контроль Git**: исключить из игнора `.tools/check-agent-rules.ts` в [.gitignore](file:///a:/a-node_2.0/.gitignore#L21) (или перенести скрипт в трекаемую папку и обновить `package.json`), чтобы `npm run verify` работал на чистом клоне и в worktree.
- [x] Прогнать `npm run verify` и удалить выполненные пункты из [01-errors.md](file:///a:/a-node_2.0/notes/audits/2026-11-26/01-errors.md) и [04-agent-opt.md](file:///a:/a-node_2.0/notes/audits/2026-11-26/04-agent-opt.md).
