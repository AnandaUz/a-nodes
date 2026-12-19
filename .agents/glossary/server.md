## Сервер и API / Server & Node Service

Backend-слой на Express 5 + Mongoose: авторизация, многопользовательская изоляция (`UI`), пакетное сохранение нод и пересчёт OUT-фреймов.

### Term Mapping

- **node.service**: Бизнес-логика загрузки досок, `bulkWrite` сохранения, корзины и OUT-фреймов.
- **node.controller**: HTTP-слой валидации DTO (`zod`), проверки авторизации и ответов REST API.
- **Node.ts**: Mongoose-схема коллекции `Nodes` с индексами по `pI`, `UI`, `inTrash`, `lU`, `c`.

### Code References

- **Server**:
  - [node.service.ts](file:///a:/a-node_2.0/server/src/services/node.service.ts) — Фасад и запись (`bulkSaveNodes` с частичными патчами `dirtyFields`, удаление, миграция `UI`) + реэкспорт подсервисов.
  - [nodeMutation.helper.ts](file:///a:/a-node_2.0/server/src/services/nodeMutation.helper.ts) — Единое ядро мутаций: ленивая аллокация `lID` с метаданными `maxLID`, ремаппинг ссылок (`L`, `f`, `A`, `K`, `P`), инкремент `v`/`lU`, пакетная запись/очистка `DeskChange` и каскадная инвалидация `out`-кэша.
  - [nodeAccess.service.ts](file:///a:/a-node_2.0/server/src/services/nodeAccess.service.ts) — Проверка прав и владения страницами (`canUserAccessPage`, `getUserPageIds`).
  - [nodeRead.service.ts](file:///a:/a-node_2.0/server/src/services/nodeRead.service.ts) — Загрузка доски, курсорная дельта-синхронизация `?afterSeq`, кросс-досковые клоны и хлебные крошки.
  - [nodeOutProjection.service.ts](file:///a:/a-node_2.0/server/src/services/nodeOutProjection.service.ts) — Динамическая проекция OUT-фреймов (`buildPagesOutProjections`, `invalidatePageOutCache`, `touchPagesForOutDelta`).
  - [nodeQuickAdd.service.ts](file:///a:/a-node_2.0/server/src/services/nodeQuickAdd.service.ts) — Быстрое добавление заметок (`findQuickTargets`, `createQuickNode`).
  - [nodeRevision.service.ts](file:///a:/a-node_2.0/server/src/services/nodeRevision.service.ts) — Снимки истории текста `NodeRevision` (коалесценция 5 мин, крупное сокращение, откат).
  - [textMerge3Way.ts](file:///a:/a-node_2.0/server/src/services/textMerge3Way.ts) — Построчный 3-way merge текста `t` при конкурентных правках.
  - [NodeRevision.ts](file:///a:/a-node_2.0/server/src/models/NodeRevision.ts) — Mongoose-модель `NodeRevision` с TTL-индексом 60 дней.
  - [NodeBody.ts](file:///a:/a-node_2.0/server/src/models/NodeBody.ts) — Mongoose-модель `NodeBodies` для вынесения текстов свыше 4 КБ (`nodeId`, `fullText`, `hash`, `byteLength`, `updatedAt`).
  - [nodeBody.service.ts](file:///a:/a-node_2.0/server/src/services/nodeBody.service.ts) — Разделение текста на превью и `NodeBodies`, чтение `GET /nodes/:id/body` и каскадная очистка тел.
  - [Attachment.ts](file:///a:/a-node_2.0/server/src/models/Attachment.ts) — Mongoose-модель `Attachments` для метаданных бинарных вложений в GCS/S3.
  - [objectStorage.service.ts](file:///a:/a-node_2.0/server/src/services/objectStorage.service.ts) — Адаптеры объектного хранилища (`GcsObjectStorageAdapter`, `S3ObjectStorageAdapter`) для подписанных URL.
  - [attachment.service.ts](file:///a:/a-node_2.0/server/src/services/attachment.service.ts) — Загрузка/скачивание/удаление вложений с контролем MIME/размера и квот пользователя (`storageUsedBytes`/`storageQuotaBytes`).
  - [attachment.routes.ts](file:///a:/a-node_2.0/server/src/routes/attachment.routes.ts) — REST-роуты `/api/attachments/*` (квота, upload-url, confirm, download-url, delete).
  - [node.controller.ts](file:///a:/a-node_2.0/server/src/controllers/node.controller.ts) — REST-обработчики `/nodes/*` и идемпотентный кэш/in-flight дедупликация `X-Mutation-Id` с изоляцией по `userId`.
  - [dto.schemas.ts](file:///a:/a-node_2.0/server/src/schemas/dto.schemas.ts) — Строгие Zod-схемы входных DTO (`saveNodeItemSchema`, `exDataDtoSchema`, нормализация `f`).
  - [Node.ts](file:///a:/a-node_2.0/server/src/models/Node.ts) — Схема, `maxLID` и составные индексы MongoDB (`{ pI: 1, UI: 1, lU: 1 }`, `{ UI: 1, inTrash: 1, lU: -1 }`, `{ pI: 1, inTrash: 1, lU: -1 }`).
  - [syncNodeIndexes.ts](file:///a:/a-node_2.0/server/src/scripts/syncNodeIndexes.ts) — Идемпотентный скрипт синхронизации индексов `Node.syncIndexes()`.
  - [dbIntegrity.service.ts](file:///a:/a-node_2.0/server/src/services/dbIntegrity.service.ts) — Фоновый воркер автоочистки корзины старше 30 дней (с сохранением будущих отложенных задач) и самодиагностики целостности графа (сироты `pI`, висячие клоны `c`, дубли `lID`, циклы `parentLID`).
  - [admin.routes.ts](file:///a:/a-node_2.0/server/src/routes/admin.routes.ts) — Админ-эндпоинты `/api/admin/db-integrity` и `/api/admin/trash-cleanup`.
  - [dbIntegrity.ts](file:///a:/a-node_2.0/server/src/scripts/dbIntegrity.ts) — CLI-скрипт ручного запуска очистки корзины и аудита целостности (`--dry-run`).
  - [mongoTransaction.ts](file:///a:/a-node_2.0/server/src/utils/mongoTransaction.ts) — Транзакционный хелпер `runInTransaction` (`startSession` + `withTransaction`) с автоматическим fallback для standalone-окружений и тестов.
  - [backup.service.ts](file:///a:/a-node_2.0/server/src/services/backup.service.ts) — Ежедневные полные и часовые инкрементальные бэкапы в сжатом EJSON (`gzip`) в GCS/S3 с ротацией и точечным восстановлением (`restoreDesk` / `restoreUser`).
  - [backup.routes.ts](file:///a:/a-node_2.0/server/src/routes/backup.routes.ts) — Cron-триггер `/api/backup/run` (по секретному ключу) и админ-эндпоинты `/api/backup/restore/desk`, `/api/backup/restore/user`.
  - [sse.service.ts](file:///a:/a-node_2.0/server/src/services/sse.service.ts) — Realtime-уведомления.

### Lifecycle

1. **Запрос**: Express middleware проверяет JWT/сессию и кладёт `req.user.id`.
2. **Валидация**: Контроллер валидирует тело запроса через Zod-схемы (`server/src/schemas/`).
3. **Изоляция**: Сервис фильтрует/проставляет `UI` (`req.user.id`) и проверяет владение доской (`pI`).
4. **БД и SSE**: Выполняется `bulkWrite`/запрос в MongoDB и при необходимости рассылается SSE-уведомление.
