## Мини-иконка дозагрузки / Mini Loading Indicator

Индикатор фоновой дозагрузки и сверки кэша доски с сервером, отображаемый в шапке приложения.

### Term Mapping

- **CLoading (`c-loading[mini]`)**: Компонент анимированного mini-canvas с тремя соединёнными нодами.
- **ServerPersistence**: Менеджер жизненного цикла данных доски, инициирующий показ и скрытие иконки при фоновой загрузке.
- **loader:mini:show / loader:mini:hide**: Глобальные CustomEvent-события переключения видимости индикатора.

### Code References

- **View / Component**:
  - [loading.ts](file:///a:/a-node_2.0/client/src/components/loading/loading.ts) — Веб-компонент `<c-loading>`, логика canvas-анимации и слушатели событий.
  - [loading.scss](file:///a:/a-node_2.0/client/src/components/loading/loading.scss) — Стили и плавная анимация раскрытия ширины (`width: 28px`).
  - [header.ts](file:///a:/a-node_2.0/client/src/components/header.ts) — Размещение `<c-loading mini>` в блоке шапки.
- **Logic**:
  - [serverPersistence.ts](file:///a:/a-node_2.0/client/src/features/core/serverPersistence.ts) — Диспатч событий `loader:mini:show` и `loader:mini:hide` при сверке с сервером.
  - [snapshotUtils.ts](file:///a:/a-node_2.0/client/src/features/nodes/snapshotUtils.ts) — Сравнение кэшированного снимка со свежим (`areSnapshotsEqual`).

### Lifecycle

1. **Мгновенный старт из кэша**: При переходе на доску снимок считывается из `deskSnapshotStore` (IndexedDB) и сразу отображается пользователю.
2. **Активация индикатора**: `ServerPersistence.init()` диспатчит событие `loader:mini:show`, иконка плавно выезжает в шапке.
3. **Фоновая сверка**: Отправляется запрос `api.loadNodes()`; полученный снимок сравнивается с локальным через `areSnapshotsEqual()`.
4. **Скрытие индикатора**: В блоке `finally` фонового промиса диспатчится `loader:mini:hide`, останавливая анимацию и скрывая элемент.
