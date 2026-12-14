## Степер / Stepper (`!степер`)

Глобальный переиспользуемый UI-компонент числового ввода с кнопками уменьшения/увеличения (стрелки влево/вправо). Общий для всех проектов, разрабатывается в библиотеке `a-ui` (`A:\a-ui`).

### Как редактировать `!степер`

1. **Исходники только в `A:\a-ui`**: все правки логики, разметки и стилей вносить исключительно в [A:\a-ui\src\components\c-stepper\](file:///A:/a-ui/src/components/c-stepper/c-stepper.ts), а не в локальные копии внутри проектов.
2. **Локальная разработка**: подключить `a-ui` через `npm link` (или локальный путь в момент отладки), чтобы изменения в `A:\a-ui` применялись в проекте мгновенно без переустановки.
3. **Публикация изменений для Vercel / CI**: после правок в `A:\a-ui` сделать `git commit` и `git push` в репозиторий `a-ui`, затем в проекте-потребителе (`a-node_2.0`) обновить пакет (`npm update a-ui`). В `package.json` проекта зависимость `a-ui` должна ссылаться на Git-репозиторий (`github:<user>/a-ui`), а не на локальный путь `file:`.

### Term Mapping

- **CStepper (`<c-stepper>`)**: Глобальный нативный Custom Element с Shadow DOM, управляющий числовым значением в диапазоне `[min, max]` с шагом `step`. Поддерживает кнопки (с автоповтором), скраббинг мышью (drag влево/вправо), двойной клик (выделение), колесо мыши (`wheel`), клавиатуру (`ArrowUp/Down`, `PageUp/Down`, `Home/End`, `Enter`, `Escape`) и сброс в `defaultValue` по `Alt + Click`.
- **StepperInputEventDetail / StepperChangeEventDetail**: События `input` и `change` с `bubbles: true, composed: true`.

### Code References

- **Глобальная библиотека (`A:\a-ui`)**:
  - [index.ts](file:///A:/a-ui/src/components/c-stepper/index.ts) — Регистрация `<c-stepper>` (`customElements.define`) и экспорт класса/типов.
  - [c-stepper.ts](file:///A:/a-ui/src/components/c-stepper/c-stepper.ts) — Логика компонента, атрибуты (`value`, `min`, `max`, `step`, `disabled`, `label`, `default-value`).
  - [c-stepper.html](file:///A:/a-ui/src/components/c-stepper/c-stepper.html) — Разметка (`btn-decrement`, `input[role="spinbutton"]`, `btn-increment`, `label`).
  - [c-stepper.scss](file:///A:/a-ui/src/components/c-stepper/c-stepper.scss) — Стили и CSS parts (`wrapper`, `stepper`, `btn`, `btn-decrement`, `btn-increment`, `value`, `label`).
- **Подключение в `a-node_2.0`**:
  - [package.json](file:///a:/a-node_2.0/client/package.json) — Зависимость `"a-ui": "github:AnandaUz/a-UI"` (импорт `"a-ui/c-stepper"`).

### Lifecycle

1. **Инициализация**: При подключении в DOM (`connectedCallback`) рендерит шаблон в Shadow DOM и привязывает слушатели кнопок, скраббинга, колеса, клавиатуры и подписи.
2. **Изменение значения**: Обновляет значение через кнопки, скраббинг мышью, колесо, ввод с клавиатуры (`Escape` откатывает ввод), `Alt + Click` (сброс в `defaultValue`) или внешние свойства/атрибуты.
3. **Валидация и синхронизация**: Ограничивает значение в `[min, max]` с учётом точности `step`, обновляет `aria-*` и состояние `disabled` кнопок, генерирует `input` и `change`.
