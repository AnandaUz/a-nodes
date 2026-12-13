# Core Directives

- **Вопросы в запросе:** Если сообщение пользователя содержит вопрос (например, «в чём ошибка?», «как исправить?», «почему?»), запрещено автоматически переходить к изменению кода (даже при триггере `!баг`). Сначала дать краткий разбор причины и план решения, после чего спросить подтверждение перед реализацией.
- **Tests & Commands:** Тесты только при `/a-fix-bug` (`!баг`) или `/a-create-test` (`аСоздаёмТест`) и при проверке регрессий. Описания тестов на русском. Запуск с компактным выводом: `npx vitest run --reporter=dot <target.test.ts>` или `npx vitest related --run --reporter=dot <file.ts>`.
- **Bitmasks & Packed Fields (`s`, `L`, `A`, `D`, `P`):** Запрещено прямое присваивание сырых чисел упакованных полей (`node.s = ...`, `node.L = ...`, `node.A = ...`, `node.D = ...`, `node.P = ...`), ручные битовые маски и смена `lID` у существующих нод в обход каскадного обновления. Изменение состояния нод производить строго через свойства модели (`node.lID`, `node.frame.isFrame`, `node.hiddenBD`, `node.list.tab`, `node.list.index`, `node.list.parentLID`, `node.clones.mainNodeLID`, `node.repeatMode`, `node.selectedOutLID`, `node.outLimit`) или типизированные хелперы (`patchLIDInS`, `reassignNodeLID`, `packL`). Упаковка в числа разрешена только внутри `toDB()`. Любые битовые операции обязаны завершаться `>>> 0`.
- **TypeScript (erasableSyntaxOnly):** Запрещены parameter properties в конструкторах и `enum` (union types / `as const`).
- **Verification:** Перед завершением задачи прогонять `npm run verify` (typecheck client+server + `npm run check:rules` + тесты). Для быстрой проверки только типов — `npm run typecheck`.
- **Dev-серверы:** Dev-серверы уже запущены пользователем (`dev:client`, `dev:server`). Запрещено запускать или перезапускать их без прямого указания.
- **Ротация сессий:** Завершать текущий диалог по завершении задачи (`..<задача>`), новую фичу начинать в чистом диалоге.

# Project Keywords

- `@путь/к/файлу` или `!<Класс.метод>`: переходить напрямую к файлу/методу без предварительного grep-поиска.
- `/a-fix-bug` или `!баг`: запуск скилла `.agents/skills/a-fix-bug/SKILL.md` (при наличии вопроса в запросе — сначала анализ причины и запрос подтверждения).
- `/a-create-test` или `аСоздаёмТест <Класс|Модуль>`: запуск скилла `.agents/skills/a-create-test/SKILL.md`.
- `/a-deploy` или `!деплой`: запуск скилла `.agents/skills/a-deploy/SKILL.md`.
- `!найти <запрос>`: резолв `!<term>` через `.agents/glossary/`, затем точечный grep с фильтрами `Includes` и узким `SearchPath`. Вывод: только кликабельные ссылки на код.

# Glossary Contribution Rules

При добавлении или обновлении терминов:

- Создавать/обновлять отдельный файл в `.agents/glossary/<term>.md` и регистрировать в `.agents/glossary/index.md`.
- Формат заголовка: `## <Russian Term> / <English Term>`.
- Однострочное определение назначения.
- Компактный список маппинга сущностей (Logic, View, DB/Manager).
- 3-5 шагов жизненного цикла (Lifecycle).
