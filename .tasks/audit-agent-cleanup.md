# Пакет `audit-agent-cleanup`: Гигиена `.tasks/`, глоссария и ignore-файлов

**Цель:** Снизить шум в контексте агента, убрать дубликаты в `.agents/glossary/`, очистить завершённые трекеры `.tasks/` и навести порядок в `.gitignore` (источник: [04-agent-opt.md](file:///a:/a-node_2.0/notes/audits/2026-11-26/04-agent-opt.md)).  
**Done:** Все пункты выполнены, `npm run verify` возвращает код `0`, решённые пункты удалены из `notes/audits/2026-11-26/04-agent-opt.md` (файл/папка удаляются при пустоте по правилу самоочищения).

## Чек-лист

- [x] `[P2][S]` **Очистить завершённые и нецелевые файлы в `.tasks/`**:
  - Удалить полностью выполненные `.tasks/агент.md`, `.tasks/синхрон.md`, `.tasks/синхрон2.md`.
  - Перенести спецификацию `.tasks/быстрыеЗаписи.md` в `docs/QUICK_NOTES.md` (проверить ссылки через `npm run check:rules`).
  - Сжать `.tasks/аут.md`, оставив только 3 открытых пункта.
  - Актуализировать `.tasks/советы.md`: вычеркнуть уже реализованные механики (индикатор синхронизации, версии `v`/`baseV`, контекстное меню в header) и при необходимости перенести бэклог в `docs/ROADMAP.md`.
- [x] `[P2][S]` **Устранить дубликаты в `.agents/glossary/`**:
  - Удалить побайтовый дубль [.agents/glossary/синхронизация.md](file:///a:/a-node_2.0/.agents/glossary/синхронизация.md) (основной файл — `persistence.md`).
  - Перенести актуальное содержимое (с `SyncStatus`) из [.agents/glossary/миниИконкаДозагрузки.md](file:///a:/a-node_2.0/.agents/glossary/миниИконкаДозагрузки.md) в [.agents/glossary/mini-loading.md](file:///a:/a-node_2.0/.agents/glossary/mini-loading.md) и удалить кириллический дубль.
- [x] `[P2][S]` **Привести в порядок `.gitignore`**: удалить дублирующиеся строки (`node_modules`, `dist`, `.DS_Store`, `npm-debug.log*`) и бессмысленный `.git/`, согласовать правила для `.tools/`, `.data/` и `notes/`.
- [x] `[P3][S]` **Усилить `check-agent-rules.ts`**: добавить в [check-agent-rules.ts](file:///a:/a-node_2.0/.tools/check-agent-rules.ts) проверку 1-в-1 соответствия всех `.agents/glossary/*.md` записям в `index.md`.
- [x] Прогнать `npm run verify` и удалить выполненные пункты из [04-agent-opt.md](file:///a:/a-node_2.0/notes/audits/2026-11-26/04-agent-opt.md).
