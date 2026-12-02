# Рефакторинг: разделить гидратацию и патч живой ноды (`fromDB` → `applyServerState`)

## Контекст
Причина серии заплаток из `.tasks/ищу_ошибку.md`: `fromDB()` используется и для гидратации, и для наложения серверного состояния на живую (редактируемую) ноду — сбрасывает `lID`, `x/y`, `title`, не пересчитывает `setPositionForChildren()`.

## Правила
- Новый диалог, `/compact` между блоками. Читать узкие диапазоны (±40 строк), grep только с `Includes: *.ts`.
- Логи `textEditDebugLogger` НЕ удалять до команды пользователя.
- Битовые поля — только через свойства модели (см. GEMINI.md).
- Каждую удалённую заплатку — отдельным `!коммит`.
- После каждого блока: запись в `.tasks/ищу_ошибку.md`.

## Целевая модель `applyServerState(node, data, ctx)`
- В edit-режиме клиентские поля не затираются: `title`, `lID`, позиция в списке.
- `x/y = null` у ребёнка списка → позиция считается через `parent.list.setPositionForChildren()`, не обнуляется.
- Пересчёт списка — один раз, внутри функции.
- `fromDB()` остаётся только для гидратации новых нод.

## Блок 1 — Карта (flash)
- [x] grep `fromDB(` в `client/src/features`, классифицировать: гидратация / патч живой ноды (таблица ≤15 строк)
- [x] прочитать `fromDB` в `LNode`, `applyPendingRemoteUpdate` (`nodeSnapshotDiff.ts`), `applyBatchSaveSuccess` (`PersistenceQueue.ts`)
- [x] зафиксировать список полей: клиентские / серверные / вычисляемые

## Блок 2 — Тест-инвариант (`/a-create-test`)
- [x] нода-ребёнок списка с `x/y = null` после применения серверного состояния сохраняет `lID`, позицию, `title` в edit-режиме
- [x] вне edit-режима `title` обновляется с сервера
- [x] `setPositionForChildren` вызывается ровно один раз
- [x] тест падает на текущем коде (красный)

## Блок 3 — Реализация
- [x] `applyServerState` по правилам выше
- [x] перевести `nodeSnapshotDiff.ts` (`applyPendingRemoteUpdate`)
- [x] перевести `PersistenceQueue.ts` (`applyBatchSaveSuccess`)
- [x] остальные «патч»-вызовы из карты
- [x] тест из блока 2 зелёный

## Блок 4 — Удаление заплаток (по одной, отдельные коммиты)
- [x] `oldLID` / `prevX` / `prevY` и повторный `ensureLID` в `nodeSnapshotDiff.ts` / `nodeTextCreation.ts`
- [x] `preserveTitle` / ручной `pendingRemoteUpdate` в `turnOff_EditTitleMode`
- [x] ручной `setPositionForChildren` в `applyBatchSaveSuccess`
- [x] после каждого удаления — тест + typecheck

## Блок 5 — Проверка
- [x] `npm run verify`
- [ ] вручную: ввод, Enter (новая строка), Esc, клик по меню, перезагрузка с `pendingMutations`, SSE-дельта во время ввода
- [ ] `window.__textEditLogs` без `LOST_TEXT`

## Что улучшить на будущее
- [x] **Модель владения полями:** явная таблица «кто владеет полем» (клиент / сервер / вычисляется) в одном файле; `applyServerState` читает её, а не хардкод.
- [x] **Версионирование (`rev` / `updatedAt`):** серверное состояние старше локальной правки отбрасывается автоматически, без `pendingRemoteUpdate`.
- [x] **Состояние редактирования как конечный автомат:** `idle → editing → committing → idle` вместо набора флагов (`isEditMode`, `core.mode.textEditing`, `pendingRemoteUpdate`).
- [x] **Единая очередь мутаций:** локальные правки, ответы сохранения и SSE проходят через один упорядоченный применитель.
- [x] **Один владелец `pendingMutations` в IndexedDB:** убрать `consumedOrphanKeys`, legacy-store; миграция схемы с версией.
- [x] **Инварианты в рантайме (dev-режим):** `assert` — ребёнок списка не имеет `x=0,y=0` при `tab >= 0`; `lID` не меняется в edit-режиме.
- [x] **Property-based / сценарные тесты:** случайные последовательности «ввод / Enter / SSE / save-ответ / blur» против модели.
- [x] **Логирование через флаг:** постоянный `logTextEdit` за `localStorage`-флагом вместо удаления (после команды пользователя на чистку).
- [x] **Тесты на гонки:** сохранение и SSE во время ввода как обязательный сценарий регрессии.
