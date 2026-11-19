## хлебныеКрошки / Breadcrumbs

Управляющий навигационный элемент отображения цепочки предков до текущей открытой доски, расположенный в блоке `.page-title` деска вровень с большим заголовком страницы.

### Term Mapping

- **хлебныеКрошки**: Компонент `<c-breadcrumbs>` (`CBreadcrumbs`) с цепочкой предков до текущей открытой доски.
- **разделитель**: Шеврон-стрелка `>` (`stroke: #FF7700`) между звеньями цепочки и перед текущим заголовком.
- **заголовок доски**: Большой `<h1>` деска, завершающий визуальную цепочку навигации.

### Code References

- **Logic**:
  - `client/src/features/breadcrumbs/breadcrumbsService.ts` — Хранилище цепочки, подписка и реактивное обновление при переходах и смене заголовков.
  - `client/src/router.ts` — Сброс/настройка цепочки при переходах между разделами и главной.
- **View / CSS**:
  - `client/src/components/c-breadcrumbs/c-breadcrumbs.ts` — Web Component на Custom Elements (`<c-breadcrumbs>`).
  - `client/src/components/c-breadcrumbs/c-breadcrumbs.scss` — Стили звеньев (`#ff8f20`, шрифт Montserrat 13px) и SVG-разделителей.
  - `client/src/features/desk/desk.html` — Размещение компонента `<c-breadcrumbs>` внутри `.page-title` между логотипом и `<h1>`.
  - `client/src/features/desk/desk.scss` — Выравнивание в одну линию с логотипом и заголовком (`align-items: center`).
- **DB / Manager / Server**:
  - `server/src/services/node.service.ts` — Рекурсивное восстановление цепочки предков через `pageId` ноды страницы при загрузке деска.
  - `server/src/controllers/node.controller.ts` — Передача `breadcrumbs` в ответе API деска.
  - `client/src/features/core/serverPersistence.ts` — Сохранение и считывание `breadcrumbs` в `DeskSnapshot` и IndexedDB кэше.

### Lifecycle

1. **Инициализация / Маршрут**: При открытии роута или загрузке деска с сервера/кэша `breadcrumbsService` получает цепочку предков.
2. **Отображение View**: `<c-breadcrumbs>` рендерит кликабельные ссылки на родительские доски с замыкающим разделителем перед `<h1>`.
3. **Навигация**: Клик по звену вызывает `router.navigate(url)`, клик по логотипу возвращает на главную `/`.
4. **Обновление заголовка**: При переименовании ноды текущего деска `core.store` на лету обновляет название в `breadcrumbsService`.

