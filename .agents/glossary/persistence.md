## Синхронизация и кэш / Persistence & Offline Cache

Надёжная синхронизация данных графа узлов между локальным IndexedDB-кэшем, сервером MongoDB и клиентами в разных вкладках и браузерах.

### Term Mapping

- **ServerPersistence**: Клиентский координатор жизненного цикла синхронизации, дебаунса, backoff-повторов и дельт.
- **PersistenceQueue**: Очередь исходящих мутаций с поддержкой дебаунса, батчинга и повторных попыток.
- **PersistenceHydrator**: Модуль первоначальной и фоновой гидратации деска из IndexedDB и сетевого API.
- **PersistenceDeltaSync**: Компонент расчёта и точечного применения дельт состояния графа.
- **SyncStatus / syncStatus**: Единый конечный автомат статуса (`synced`, `saving`, `syncing`, `offline`, `error`).
- **deskSnapshotStore**: Хранилище снимков досок и `pending_mutations` в IndexedDB с взаимным исключением через `Web Locks API` и `enqueueWrite`.
- **TabSyncChannel**: Широковещательный межвкладочный канал `BroadcastChannel` для координации вкладок одного браузера.
- **Node Revisions (`v`, `baseV`)**: Монотонные серверные ревизии для полевого объединения правок и предотвращения тихих перезаписей.
- **pendingRemoteUpdate & Single-shot restore**: Буферизация внешних правок/удалений во время ввода с применением после сохранения, и защита от случайного воскрешения через одноразовый флаг `restore: true`.
- **Детерминированное разрешение `lID`**: Схождение к единому `lID` без циклов при одновременном создании узлов в разных браузерах.

### Code References

- **Client**:
  - [serverPersistence.ts](file:///a:/a-node_2.0/client/src/features/core/serverPersistence.ts) — Дебаунс-сохранение, `applyDelta`, обработка ошибок и keepalive.
  - [PersistenceQueue.ts](file:///a:/a-node_2.0/client/src/features/core/persistence/PersistenceQueue.ts) — Очередь исходящих мутаций, батчинг частичных патчей (`toDBPatch`), мёрж `lastSyncedSnapshot` и повторные попытки с backoff.
  - [PersistenceSaver.ts](file:///a:/a-node_2.0/client/src/features/core/persistence/PersistenceSaver.ts) — Дебаунс-сохранение батчей, генерация и переиспользование `X-Mutation-Id` при ретраях.
  - [PersistenceHydrator.ts](file:///a:/a-node_2.0/client/src/features/core/persistence/PersistenceHydrator.ts) — Гидратация графа узлов из кэша IndexedDB и сверка с сервером по `deskSeq`.
  - [PersistenceDeltaSync.ts](file:///a:/a-node_2.0/client/src/features/core/persistence/PersistenceDeltaSync.ts) — Точечная синхронизация дельт по курсору `lastDeskSeq` (fallback `since`) и слияние изменений.
  - [syncStatus.ts](file:///a:/a-node_2.0/client/src/features/core/syncStatus.ts) — Менеджер состояний синхронизации.
  - [tabSyncChannel.ts](file:///a:/a-node_2.0/client/src/services/storage/tabSyncChannel.ts) — Межвкладочный обмен событиями мутаций.
  - [deskSnapshotStore.ts](file:///a:/a-node_2.0/client/src/services/storage/deskSnapshotStore.ts) — IndexedDB-снапшоты (`desk_snapshots`, `pending_mutations_v2`) и отдельный store `node_bodies` (`nodeBodyStore`) с `withStorageLock`.
  - [nodeBodyLoader.ts](file:///a:/a-node_2.0/client/src/features/nodes/nodeBodyLoader.ts) — Ленивая догрузка длинных текстов нод (`hasBody: true`) с кэшированием в `node_bodies` и дедупликацией запросов.
  - [nodeSnapshotDiff.ts](file:///a:/a-node_2.0/client/src/features/nodes/nodeSnapshotDiff.ts) — Точечный diff дельт, санитация связей и разрешение коллизий `lID`.
- **Server**:
  - [node.service.ts](file:///a:/a-node_2.0/server/src/services/node.service.ts) — Полевой и текстовый 3-way merge (`baseT` + `mergeText3Way`) при конфликте версий `baseV < v`, защита от воскрешения `inTrash`.
  - [textMerge3Way.ts](file:///a:/a-node_2.0/server/src/services/textMerge3Way.ts) — Построчный/абзацный 3-way merge поля `t`.
  - [nodeRevision.service.ts](file:///a:/a-node_2.0/server/src/services/nodeRevision.service.ts) — История текстовых ревизий `NodeRevision` с окном коалесценции 5 мин и защитой от крупного сокращения.
  - [nodeMutation.helper.ts](file:///a:/a-node_2.0/server/src/services/nodeMutation.helper.ts) — Атомарное выделение `lID` через `maxLID` (страница/пользователь) без полного скана доски, `DeskChange` и `cascadeTouchAffectedPages`.
  - [nodeRead.service.ts](file:///a:/a-node_2.0/server/src/services/nodeRead.service.ts) — Курсорная дельта-синхронизация `?afterSeq` по индексу `{ pI: 1, seq: 1 }` и fallback `since - 1000ms`.
  - [sse.service.ts](file:///a:/a-node_2.0/server/src/services/sse.service.ts) — Шина `RealtimeBus` и stateless HMAC-тикеты.

### Lifecycle

1. **Локальная мутация**: Изменение узла помещает его в `dirtyNodes`, статус переходит в `saving`.
2. **Сериализация и запись в IndexedDB**: Снимок доски и `pending_mutations` атомарно сериализуются под Web Lock.
3. **Отправка на сервер**: `PUT /nodes/saveNodes` отправляет батч с `baseV` и заголовком `X-Mutation-Id`; сервер дедуплицирует ретраи (по `${userId}:${mutationId}`), атомарно инкрементирует `v` и фиксирует монотонный `serverTime`.
4. **SSE & Tab-Sync оповещение**: Сервер рассылает `nodes_updated` другим браузерам; текущая вкладка уведомляет соседние через `TabSyncChannel`.
5. **Точечная дельта**: Получатели подтягивают изменения через безопасное окно дельты, детерминированно разрешают коллизии `lID` и точечно обновляют граф.
