## хлебныеКрошки / Breadcrumbs

Управляющий навигационный элемент отображения цепочки предков до текущей открытой доски, расположенный в блоке `.page-title` деска над заголовком страницы `<h1>` справа от логотипа. "Главная страница" исключается из крошек, так как переход на неё обеспечивает логотип.

### Term Mapping

- **хлебныеКрошки**: Компонент `<c-breadcrumbs>` (`CBreadcrumbs`) с цепочкой предков над `<h1>` (без корневой главной страницы).
- **разделитель**: Шеврон-стрелка `>` (`stroke: #ff8f20`, толщина 2px) между звеньями цепочки.
- **заголовок доски**: Большой `<h1>` деска, расположенный под хлебными крошками.

### Code References

- **Logic**:
  - `client/src/features/breadcrumbs/breadcrumbsService.ts` — Хранилище цепочки, подписка и реактивное обновление при переходах и смене заголовков.
  - `client/src/router.ts` — Сброс/настройка цепочки при переходах между разделами и главной.
- **View / CSS**:
  - `client/src/components/c-breadcrumbs/c-breadcrumbs.ts` — Web Component на Custom Elements (`<c-breadcrumbs>`), фильтрация главной страницы и скрытие при пустом списке.
  - `client/src/components/c-breadcrumbs/c-breadcrumbs.scss` — Стили звеньев (`#ff8f20`, шрифт Montserrat 14px) и SVG-разделителей (5x9px).
  - `client/src/features/desk/desk.html` — Размещение `.page-title-content` (`<c-breadcrumbs>` над `<h1>`) рядом с логотипом.
  - `client/src/features/desk/desk.scss` — Колоночная верстка `.page-title-content` и выравнивание с логотипом.
- **DB / Manager / Server**:
  - `server/src/services/nodeRead.service.ts` — Рекурсивное восстановление цепочки предков с исключением корневой главной страницы.
  - `server/src/controllers/node.controller.ts` — Передача `breadcrumbs` в ответе API деска.
  - `client/src/features/core/serverPersistence.ts` — Сохранение и считывание `breadcrumbs` в `DeskSnapshot` и IndexedDB кэше.

### Lifecycle

1. **Инициализация / Маршрут**: При открытии роута или загрузке деска с сервера/кэша `breadcrumbsService` получает цепочку предков без "Главной страницы".
2. **Отображение View**: `<c-breadcrumbs>` рендерит кликабельные ссылки на родительские доски над `<h1>`.
3. **Навигация**: Клик по звену вызывает `router.navigate(url)`, клик по логотипу возвращает на главную `/`.
4. **Обновление заголовка**: При переименовании ноды текущего деска `core.store` на лету обновляет название в `breadcrumbsService`.

