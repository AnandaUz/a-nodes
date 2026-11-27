## Realtime SSE / Server-Sent Events

Однонаправленный поток серверных уведомлений для синхронизации изменений доски между вкладками, окнами и устройствами.

### Term Mapping

- **RealtimeBus**: Абстракция шины событий для рассылки дельт (in-memory для single-instance, Redis/Mongo для multi-instance).
- **SSEService**: Реестр клиентских SSE-соединений, комнат десков/пользователей (`user:${userId}`) и выдачи одноразовых stateless HMAC-тикетов.
- **PersistenceSSEClient**: Клиентский менеджер единого SSE-подключения на origin через Web Locks (`anodes_sse_user_${userId}`), watchdog-таймером (40с), авто-реконнектом и мостом в `TabSyncChannel`.
- **userEventsController**: Серверный SSE-поток пользователя (`GET /nodes/events`) для доставки событий всех доступных десков в единое соединение.
- **Дельта-синхронизация**: Подгрузка изменившихся узлов через безопасное окно перекрытия `since - 1000ms`, обработка удалений `removedIds` и отложенная синхронизация скрытых вкладок.

### Code References

- **Server**:
  - [sse.service.ts](file:///a:/a-node_2.0/server/src/services/sse.service.ts) — Шина `RealtimeBus`, подключение клиентов, heartbeat, stateless HMAC-тикеты.
  - [node.controller.ts](file:///a:/a-node_2.0/server/src/controllers/node.controller.ts) — Контроллеры `userEventsController`, `deskEventsController` и рассылка `broadcastAffectedDesks`.
  - [node.routes.ts](file:///a:/a-node_2.0/server/src/routes/node.routes.ts) — Роуты `/nodes/events` и `/nodes/:nodeId/events`.
  - [sse.service.test.ts](file:///a:/a-node_2.0/server/src/services/__tests__/sse.service.test.ts) — Тесты регистрации, тикетов и рассылки SSE.
- **Client**:
  - [persistenceSSE.ts](file:///a:/a-node_2.0/client/src/features/core/persistenceSSE.ts) — Клиент EventSource, Web Locks синглтон, watchdog и автодобор дельты при `onReconnect`.
  - [tabSyncChannel.ts](file:///a:/a-node_2.0/client/src/services/storage/tabSyncChannel.ts) — Межвкладочный мост `BroadcastChannel` для доставки `desk_mutation` и `sse_reconnected`.
  - [serverPersistence.ts](file:///a:/a-node_2.0/client/src/features/core/serverPersistence.ts) — Подписка на SSE, отложенная дельта на фоновых вкладках, применение дельт через `applyDelta()`.

### Lifecycle

1. **Web Locks лидер-выборка**: Все открытые вкладки браузера запрашивают Web Lock `anodes_sse_user_${userId}`. Ровно одна лидер-вкладка открывает сетевое SSE-соединение к `GET /nodes/events` с одноразовым тикетом.
2. **Heartbeat & Watchdog**: Сервер каждые 25с отправляет `: ping` и `event: ping`; клиентский watchdog перезапускает сессию при тишине >40с.
3. **Мутация**: Клиент сохраняет изменения, сервер фиксирует монотонный `serverTime` и публикует событие в `RealtimeBus` в каналы десков и пользователей `user:${userId}`.
4. **Межвкладочный мультиплексинг**: Лидер-вкладка получает `nodes_updated` с `deskId` и пересылает его в `tabSyncChannel`. Соседние вкладки фильтруют по своему `deskId` и добирают дельту через `api.loadNodes()`. Скрытые вкладки откладывают fetch до активации (`visibilitychange`).
