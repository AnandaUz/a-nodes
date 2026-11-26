## Realtime SSE / Server-Sent Events

Однонаправленный поток серверных уведомлений для синхронизации изменений доски между вкладками, окнами и устройствами.

### Term Mapping

- **RealtimeBus**: Абстракция шины событий для рассылки дельт (in-memory для single-instance, Redis/Mongo для multi-instance).
- **SSEService**: Реестр клиентских SSE-соединений, комнат десков и выдачи одноразовых stateless HMAC-тикетов.
- **PersistenceSSEClient**: Клиентский менеджер SSE-подключения с watchdog-таймером (40с) и авто-реконнектом.
- **Дельта-синхронизация**: Подгрузка изменившихся узлов через безопасное окно перекрытия `since - 1000ms` и обработка удалений `removedIds`.

### Code References

- **Server**:
  - [sse.service.ts](file:///a:/a-node_2.0/server/src/services/sse.service.ts) — Шина `RealtimeBus`, подключение клиентов, heartbeat, stateless HMAC-тикеты.
  - [node.controller.ts](file:///a:/a-node_2.0/server/src/controllers/node.controller.ts) — Контроллер `deskEventsController` и рассылка `nodes_updated`.
  - [sse.service.test.ts](file:///a:/a-node_2.0/server/src/services/__tests__/sse.service.test.ts) — Тесты регистрации, тикетов и рассылки SSE.
- **Client**:
  - [persistenceSSE.ts](file:///a:/a-node_2.0/client/src/features/core/persistenceSSE.ts) — Клиент EventSource, watchdog и автодобор дельты при `onReconnect`.
  - [serverPersistence.ts](file:///a:/a-node_2.0/client/src/features/core/serverPersistence.ts) — Подписка на SSE, применение дельт через `applyDelta()`.

### Lifecycle

1. **Билет и подключение**: Клиент запрашивает одноразовый HMAC-тикет через `POST /nodes/sse-ticket` и открывает SSE-поток к деску.
2. **Heartbeat & Watchdog**: Сервер каждые 25с отправляет `: ping` и `event: ping`; клиентский watchdog перезапускает сессию при тишине >40с.
3. **Мутация**: Клиент сохраняет изменения, сервер фиксирует монотонный `serverTime` и публикует событие в `RealtimeBus`.
4. **Доставка и сверка**: Подключенные клиенты получают `nodes_updated` с `removedIds` и добирают дельту через `api.loadNodes()`.
