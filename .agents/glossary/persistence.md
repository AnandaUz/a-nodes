## Синхронизация и кэш / Persistence & Offline Cache

Дебаунс-синхронизация грязных нод с сервером, офлайн-очередь и локальный IndexedDB-кэш снапшотов досок.

### Term Mapping

- **ServerPersistence**: Клиентский менеджер батчевого сохранения (`dirtyNodes`), дебаунса и `flushSync`.
- **deskSnapshotStore**: IndexedDB-хранилище кэша досок и отложенных мутаций (`pending_mutations`).
- **nodeSerialization**: Преобразование между моделью `LNode` и компактным DTO `INodeDB`.

### Code References

- **Logic / Managers**:
  - [serverPersistence.ts](file:///a:/a-node_2.0/client/src/features/core/serverPersistence.ts) — Дебаунс-сохранение, дельта-подгрузка, жизненный цикл синхронизации.
  - [persistenceKeepalive.ts](file:///a:/a-node_2.0/client/src/features/core/persistenceKeepalive.ts) — Синхронный сброс чанками `<= 48 KiB` при `beforeunload` (`keepalive`).
  - [persistenceSSE.ts](file:///a:/a-node_2.0/client/src/features/core/persistenceSSE.ts) — Клиентский `EventSource` с тикетами и backoff-переподключением.
  - [deskSnapshotStore.ts](file:///a:/a-node_2.0/client/src/services/storage/deskSnapshotStore.ts) — IndexedDB снапшоты досок и офлайн-очередь.
  - [nodeSerialization.ts](file:///a:/a-node_2.0/client/src/features/nodes/nodeSerialization.ts) (+ `nodeInstantiate.ts`, `nodeSnapshotDiff.ts`) — Сериализация/десериализация и diff графа нод.
  - [INodeDB.ts](file:///a:/a-node_2.0/shared/types/INodeDB.ts) — Упаковка битовых полей `s`, `L`, `A`, `D`, `P`.

### Lifecycle

1. **Пометка грязной ноды**: Мутация вызывает `node.save()` → нода попадает в `dirtyNodes`.
2. **Дебаунс**: По таймеру `ServerPersistence` формирует батч через `toDB()`.
3. **Локальный кэш**: Состояние доски и ожидающие мутации фиксируются в `deskSnapshotStore`.
4. **Отправка**: `PUT /nodes/saveNodes` отправляет батч на сервер (`Node.bulkWrite`).
5. **Выгрузка вкладки**: `beforeunload` вызывает `flushSync()` через `fetch(..., { keepalive: true })`.
