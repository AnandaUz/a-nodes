## Локальный предпрод / pProd

Локальный production-подобный стенд в `A:/pProd/a-nodes`, собираемый и запускаемый скриптом `npm run deploy` (`deploy_project.ts`) на портах `4000` (клиент) и `4005` (сервер).

### Term Mapping

- **`!пПрод` (`pProd`)**: Локальный стенд прод-сборки (`http://localhost:4000` — клиент, `http://localhost:4005` — API).
- **`deploy_project.ts`**: Скрипт сборки, копирования `dist`/`.env`, установки prod-зависимостей и перезапуска стенда (`npm run deploy`).
- **`projects.json` / `pProd_start.js` / `run.vbs`**: Центральный конфиг портов и скрытый запуск процессов `serve` (4000) и `node` (4005) в `A:/pProd`.

### Code References

- [deploy_project.ts](file:///a:/a-node_2.0/deploy_project.ts) — Сборка клиента (`VITE_API_URL=http://localhost:4005`), сборка сервера, деплой в `A:/pProd/a-nodes`, health-check.
- [package.json](file:///a:/a-node_2.0/package.json) — Скрипт `npm run deploy`.
- [projects.json](file:///A:/pProd/projects.json) — Порты и точка входа `a-nodes` (`clientPort: 4000`, `serverPort: 4005`, `serverEntry: server/server/src/index.js`).
- [pProd_start.js](file:///A:/pProd/pProd_start.js) — Остановка/запуск процессов и генерация `run.vbs`.
- [run.vbs](file:///A:/pProd/a-nodes/run.vbs) — Фоновый запуск `node server/server/src/index.js` и `npx -y serve client --single --listen 4000`.

### Lifecycle

1. **Сборка**: `npm run build` в `client` (с `VITE_API_URL=http://localhost:4005`) и в `server`.
2. **Остановка**: `pProd_start.js --stop a-nodes` завершает процессы на портах `4000` и `4005`.
3. **Копирование и конфигурация**: Обновляются `A:/pProd/a-nodes/client` и `server`, копируется `.env` с подменой `PORT=4005` и `CLIENT_URL=http://localhost:4000`, выполняется `npm install --omit=dev`.
4. **Запуск и проверка**: Генерируется и запускается `run.vbs`, затем опрашивается `http://localhost:4005/health` до `db: "connected"`.
