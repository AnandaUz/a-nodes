## Левое Меню / Left Menu (`!левоеМеню`, `!leftMenu`)

Фиксированная вертикальная панель инструментов у левого края рабочей области под логотипом `.page-title`.

### Маппинг сущностей
- **Logic / State:** `client/src/features/core/core.ts` (`togglePlanMode`), `client/src/features/core/store.ts` (`EVENTS.mode.changed`).
- **View:** `client/src/components/c-left-menu/c-left-menu.ts`, `c-left-menu.html`, `c-left-menu.scss`, `index.ts` (`<c-left-menu>`).
- **Mount / Container:** `client/src/features/desk/desk.html` (`<c-left-menu>`), импорт в `client/src/features/desk/desk.ts`.

### Жизненный цикл (Lifecycle)
1. **Инициализация:** `<c-left-menu>` монтируется в `desk.html` и фиксируется слева под логотипом (`top: 86px; left: 10px`, на `tablet_max` — `top: 52px; left: 3px`).
2. **Синхронизация:** При подключении к DOM считывает `core.mode.planMode` и подписывается на `EVENTS.mode.changed`.
3. **Действие:** Клик по кнопке `.plan-mode-btn` вызывает `core.togglePlanMode()` и обновляет состояние `is-active` / `aria-pressed`.
