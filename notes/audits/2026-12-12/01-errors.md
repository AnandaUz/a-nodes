# Критичные ошибки и сбои (2026-12-12)

- [ ] `[P1][S]` Сломаны 2 теста в `client/src/features/desk/__tests__/desk.viewport.test.ts:74,137` (ломают `npm run verify`): в коммите `8fcb79c` константа `SCALE_STEP` в `client/src/features/desk/desk.viewport.ts:15` увеличена с `0.2` до `0.3`, но тесты всё ещё проверяют `scale = 1.2` и производные `x/y`. Обновить расчёты в тестах (или экспортировать `SCALE_STEP`) и убедиться в прохождении `npm run verify`.
- [ ] `[P1][S]` Нет rate-limiting и утекает сырой `err.message` в `POST /api/digest/daily` (`server/src/routes/digest.routes.ts:26-52`): навесить `quickApiLimiter` (или отдельный лимитер) и в production скрывать детали внутренних ошибок (аналогично глобальному error-handler в `server/src/index.ts`).
