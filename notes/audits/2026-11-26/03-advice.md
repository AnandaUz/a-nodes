# Улучшения, оптимизации и DevOps

## Инфраструктура и сборка

- [ ] `[P2][S]` **Воспроизводимость Docker-сборки** в [Dockerfile](file:///a:/a-node_2.0/Dockerfile#L10-L15): использовать `npm ci` вместо `npm install` (с копированием `client/package*.json` для целостности workspace lockfile) и копировать `server/package.json` в runtime-образ при необходимости корректного resolution.
- [ ] `[P3][S]` **Удалить мёртвую зависимость `concurrently`** из корневого [package.json](file:///a:/a-node_2.0/package.json#L27): ни один скрипт проекта её не использует.
- [ ] `[P3][S]` **Убрать бинарные PNG-скриншоты (~2 MB) из Git** в `.data/` (5 файлов затреканы в репозитории, при этом `.geminiignore` описывает `.data/` как локальные дампы БД): перенести исторические скриншоты в `docs/screenshots/` либо убрать из индекса и добавить `.data/` в `.gitignore`.
- [ ] `[P3][S]` **Незакоммиченный diff и жёсткие пути в `deploy_project.ts`**: в рабочем дереве висит модификация [deploy_project.ts](file:///a:/a-node_2.0/deploy_project.ts) (CRLF/изменения); зафиксировать или откатить, а пути `A:/pProd/...` при желании вынести в env-переменные со значением по умолчанию.

## Чистота кода и документация

- [ ] `[P3][S]` **Очистить отладочные `console.log` в продакшен-коде клиента**: [nodeRenderer.ts](file:///a:/a-node_2.0/client/src/features/nodes/nodeRenderer.ts#L63), [c-popup-sort.ts](file:///a:/a-node_2.0/client/src/components/c-popup-sort/c-popup-sort.ts#L69), [news.ts](file:///a:/a-node_2.0/client/src/pages/news/news.ts#L47), [settings.ts](file:///a:/a-node_2.0/client/src/pages/settings.ts#L11).
- [ ] `[P3][S]` **Актуализировать `ARCHITECTURE.md`**: в [ARCHITECTURE.md](file:///a:/a-node_2.0/ARCHITECTURE.md#L20) и [ARCHITECTURE.md](file:///a:/a-node_2.0/ARCHITECTURE.md#L107) упоминаются несуществующие `Telegraf` и `bot.ts`, а в списке роутов не отражены SSE, `toggle-ok`, `quick-add` и `out`-проекции (в таблице битовых масок ещё указано устаревшее поле `out` как хранимое в документе, хотя `Node.ts` хранит динамическую проекцию).
- [ ] `[P3][M]` **Проверить актуальность одноразовых скриптов в `server/src/scripts/`**: файлы `loadToBase.ts`, `migrate_pages_ui.ts`, `migrate_unset_out.ts`, `migration.ts`, `clearTrash.ts` — пометить/архивировать завершённые миграции, чтобы избежать случайного запуска на production БД.
