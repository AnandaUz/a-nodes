# Сводка аудита проекта a-nodes (2026-12-12)

## Общая оценка здоровья: **B+**

`typecheck` (client + server), `check:rules` и серверные тесты проходят без ошибок, но `npm run verify` падает на 2 клиентских тестах `desk.viewport.test.ts`, а в `POST /api/digest/daily` отсутствует rate-limit и раскрывается `err.message`.

> [!NOTE]
> Проверен файл решений [decisions.md](file:///a:/a-node_2.0/notes/decisions.md) — принятый `[ACCEPTED]`-компромисс по хранению refresh-токена в `localStorage` исключён из отчёта. Осиротевшая папка предыдущего среза `notes/audits/2026-11-26/` (содержавшая только `00-overview.md` с битыми ссылками) удалена по правилу самоочищения.

## Статус проверок (`npm run verify`)

- `npm run typecheck` (client + server): **OK**
- `npm run check:rules`: **OK**
- `client` Vitest: **36/37 файлов PASSED, 2 теста FAILED** (`desk.viewport.test.ts`), 325/327 тестов PASSED
- `server` Vitest: **10/10 файлов, 96/96 тестов PASSED**

## Топ-3 ключевых блокера

1. `[P1][S]` Падение 2 тестов в [desk.viewport.test.ts](file:///a:/a-node_2.0/client/src/features/desk/__tests__/desk.viewport.test.ts) (ломает `npm run verify`).
2. `[P1][S]` Отсутствие rate-limit и утечка `err.message` в `POST /api/digest/daily` ([digest.routes.ts](file:///a:/a-node_2.0/server/src/routes/digest.routes.ts)).
3. `[P2][L]` Монолитные файлы >900 строк (`node.service.ts` — 1129, `deskSnapshotStore.ts` — 1022, `node.controller.ts` — 996).

## Статистика

- `P0`: **0**
- `P1`: **2** (`2S`)
- `P2`: **6** (`4S`, `1M`, `1L`)
- `P3`: **4** (`4S`)
- **Итого**: **12** пунктов

## Разделы отчёта

- [01-errors.md](file:///a:/a-node_2.0/notes/audits/2026-12-12/01-errors.md) — **2 `P1`** (падение тестов вьюпорта, безопасность `/api/digest/daily`)
- [02-recommendations.md](file:///a:/a-node_2.0/notes/audits/2026-12-12/02-recommendations.md) — **4 `P2`** (монолитные файлы, `any`-типы, `innerHTML` в меню, шумные логи/инварианты)
- [03-advice.md](file:///a:/a-node_2.0/notes/audits/2026-12-12/03-advice.md) — **3 `P3`** (история коммитов, миграционные скрипты, PowerShell ExecutionPolicy)
- [04-agent-opt.md](file:///a:/a-node_2.0/notes/audits/2026-12-12/04-agent-opt.md) — **2 `P2`**, **1 `P3`** (чистка `.tasks/`, проверка `notes/` в `check-agent-rules.ts`, актуализация `decisions.md`)
