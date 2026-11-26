## нодаСтраница / Page Node

Узел типа страница (`LNode_Page`, `VPage`), содержащий ссылку (`url` / `pageId`) и кнопку перехода на другую доску.

### Term Mapping

- **нодаСтраница**: Узел типа страница (`LNode_Page`, `VPage`, `type: 4`, CSS `.v-n-page`).
- **кнопка перехода**: `.btn-el` (`🔗`) — клик/тап осуществляет переход на целевую доску.
- **адрес доски**: `url` в `node.exData?.url` или `/desk/<_id>`.
- **исходящие группы (`out`)**: Динамическая проекция `OUT`-фреймов страницы в корневом поле DTO `node.out` (`IOutFrameData[]`) и битовом поле `P` (`selectedOutLID`, `outLimit`).
- **LNode_OutProxy**: Изолированный виртуальный узел, отображающий задачи из вложенной страницы.
- **плашка скрытых элементов**: `.out-more-items` («Ещё N задач…») с клик-навигацией в аут-фрейм целевой страницы.

### Code References

- **Logic**:
  - `nodes/LNode/LNode_Page.ts` — Модель узла страницы, наследует `LNode_TextEdit`, возвращает `VPage`.
  - `nodes/node-registry.ts` — Регистрация типа (`NODE_TYPES.PAGE.id = 4`).
- **View / CSS**:
  - `nodes/VNode/VPage.ts` — Представление узла, обработчики кнопки перехода `.btn-el`.
  - `nodes/VNode/styles/_page.scss` (`vNode.scss`) — Классы `.v-n-page`, `.btn-el`.
- **DB / Manager**:
  - `nodes/NodeManager.ts` — Поле `pageNode`, создание и адаптация узла страницы.

### Lifecycle

1. **Создание**: Добавляется через `NodeManager.addNode(NODE_TYPES.PAGE.id)`.
2. **Инициализация View**: `VPage` монтирует кнопку `.btn-el` (`🔗`) и настраивает слушатели клика/тапа с защитой от жестов навигации.
3. **Навигация**: Клик или тап по `.btn-el` формирует маршрут `/desk/<id>` и вызывает `app.router.navigate(url)` (или открытие в новой вкладке при middle-click).
