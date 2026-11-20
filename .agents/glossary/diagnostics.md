## Диагностика графа / Node Diagnostics

Проверка целостности графа узлов: поиск циклов, дублей `lID`/`index`, битых ссылок `parentLID`/`parentsLID` и рассинхрона клонов.

### Term Mapping

- **nodeDiagnostics**: Набор проверок инвариантов графа `LNode` (используется в dev-отладке и тестах).

### Code References

- **Logic**:
  - [nodeDiagnostics.ts](file:///a:/a-node_2.0/client/src/features/nodes/nodeDiagnostics.ts) — Валидация дерева `TList`, связей фреймов `TFrame`, клонов `TClones` и уникальности `lID`.
  - [nodeTestFactory.ts](file:///a:/a-node_2.0/client/src/features/nodes/__tests__/nodeTestFactory.ts) — Фабрика тестового окружения с поддержкой диагностики.

### Lifecycle

1. **Сбор графа**: Диагностика обходит реестр активных нод `NodeManager`.
2. **Проверка инвариантов**: Проверяются уникальность `lID`, отсутствие циклов, корректность `tab`/`index` и ссылок фреймов/клонов.
3. **Отчёт**: Возвращается структурированный список нарушений для отладки или assertion в тестах.
