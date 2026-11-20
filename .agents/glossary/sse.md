## Realtime SSE / Server-Sent Events

Однонаправленный поток серверных уведомлений для синхронизации изменений доски между вкладками и устройствами.

### Term Mapping

- **sse.service**: Серверный реестр подключений пользователей и рассылка событий по `userId`/`pageId`.
- **Дельта-синхронизация**: Подгрузка только изменившихся нод (`lU > since`) после получения SSE-сигнала.

### Code References

- **Server**:
  - [sse.service.ts](file:///a:/a-node_2.0/server/src/services/sse.service.ts) — Подключение клиентов, heartbeat, broadcast обновлений.
  - [sse.service.test.ts](file:///a:/a-node_2.0/server/src/services/__tests__/sse.service.test.ts) — Тесты регистрации и рассылки SSE.
- **Client**:
  - [serverPersistence.ts](file:///a:/a-node_2.0/client/src/features/core/serverPersistence.ts) — Подписка на серверные обновления и применение входящих дельт.

### Lifecycle

1. **Подключение**: Клиент открывает SSE-поток с авторизацией и привязкой к текущей доске.
2. **Мутация**: Другое устройство сохраняет ноды через `node.service`.
3. **Рассылка**: `sse.service` отправляет событие всем активным клиентам владельца (кроме источника).
4. **Синхронизация**: Клиент запрашивает дельту по `lU` и обновляет локальный граф/кэш.
