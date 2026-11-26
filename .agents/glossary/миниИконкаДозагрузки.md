## Мини-иконка дозагрузки / Mini Loading Indicator

Индикатор состояния синхронизации (`SyncState`), фоновой дозагрузки и сохранения данных доски в шапке приложения.

### Term Mapping

- **CLoading (`c-loading[mini]`)**: Веб-компонент анимированного mini-canvas с тремя соединёнными узлами.
- **SyncStatus / syncStatus**: Единый источник состояния (`synced`, `saving`, `syncing`, `offline`, `error`) с числом `pendingCount`.
- **ServerPersistence**: Менеджер персистентности, транслирующий мутации и сетевые фазы в статус синхронизации.
- **loader:mini:show / loader:mini:hide**: Сигналы видимости индикатора при переходах состояний.

### Code References

- **View / Component**:
  - [loading.ts](file:///a:/a-node_2.0/client/src/components/loading/loading.ts) — Веб-компонент `<c-loading>`, подписка на `sync:status` и canvas-анимация.
  - [loading.scss](file:///a:/a-node_2.0/client/src/components/loading/loading.scss) — Стили и плавная анимация раскрытия ширины (`width: 28px`).
  - [header.ts](file:///a:/a-node_2.0/client/src/components/header.ts) — Размещение `<c-loading mini>` в шапке приложения.
- **Logic**:
  - [syncStatus.ts](file:///a:/a-node_2.0/client/src/features/core/syncStatus.ts) — Менеджер состояний `SyncStatus` и диспетчеризация событий.
  - [serverPersistence.ts](file:///a:/a-node_2.0/client/src/features/core/serverPersistence.ts) — Управление состояниями `saving`, `syncing`, `synced`, `offline`, `error`.

### Lifecycle

1. **Мгновенный старт из кэша**: При открытии доски данные берутся из `deskSnapshotStore`; если есть `pendingMutations`, статус переходит в `saving`.
2. **Активация индикатора**: При начале сохранения или фоновой загрузки дельты `<c-loading mini>` активируется через `syncStatus` или событие `loader:mini:show`.
3. **Фоновая сверка**: Данные отправляются/сверяются с сервером; при обрыве сети статус фиксируется как `offline` с сохранением очереди.
4. **Скрытие и покой**: По завершению всех очередей мутаций статус становится `synced`, индикатор плавно скрывается.
