## ТГБот / Бот / Telegram Bot

Интеграция с Telegram-ботом для отправки пользователю утреннего ежедневного дайджеста отложенных задач и приёма быстрых заметок на доску.

### Term Mapping

- **Утренний дайджест**: `POST /api/digest/daily` (защищён `CRON_SECRET`, поддерживает `?dryRun=true`).
- **Конфигурация окружения**: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `ADMIN_USER_ID`, `CRON_SECRET`, `DIGEST_TIMEZONE` (по умолчанию `Asia/Tashkent`).
- **Дедупликация клонов**: Схлопывание оригинала, клонов и клонов клонов по корневому `sourceNodeId` (цепочка поля `c`) в одно сообщение дайджеста.
- **Входящие сообщения в бота**: Создание текстовых нод на доске из внешних сообщений через `GET /api/nodes/quick-targets` и `POST /api/nodes/quick-add` (`API_SECRET_KEY`, см. `!быстраяЗапись`).

### Code References

- **Routes**:
  - `server/src/routes/digest.routes.ts` — эндпоинт `POST /api/digest/daily`, проверка `x-cron-secret` / `Bearer`.
  - `server/src/routes/node.routes.ts` — эндпоинты `GET /quick-targets` и `POST /quick-add` для приёма сообщений.
- **Services**:
  - `server/src/services/telegramDigest.service.ts` — `findTodayOpenedDelayedNodes`, `formatDailyDigestMessage`, `sendTelegramMessage`, `sendDailyDelayedDigest`.
  - `server/src/services/nodeQuickAdd.service.ts` — `findQuickTargets`, `createQuickNode`.
- **Tests**:
  - `server/src/services/__tests__/telegramDigest.service.test.ts` — тесты дайджеста, часового пояса и дедупликации клонов.

### Lifecycle

1. **Запуск дайджеста**: Планировщик вызывает `POST /api/digest/daily` с заголовком `x-cron-secret`.
2. **Выборка задач**: `findTodayOpenedDelayedNodes` выбирает ноды пользователя (`D > 0`, `inTrash !== true`), у которых `days` из поля `D` совпадает с сегодняшней датой в `DIGEST_TIMEZONE`.
3. **Дедупликация родственников**: Для нод с полем `c` раскручивается цепочка до корневого оригинала; из каждого семейства клонов (оригинал + клоны + клоны клонов) остаётся ровно одна задача.
4. **Отправка в Telegram**: `formatDailyDigestMessage` собирает HTML-текст (до 4000 символов) и отправляет его в `TELEGRAM_CHAT_ID` через Telegram Bot API `sendMessage`.
5. **Приём сообщений от пользователя**: Текст, отправленный пользователем боту, передаётся в `POST /api/nodes/quick-add` и добавляется дочерней нодой в выбранный приёмник `>>`.
