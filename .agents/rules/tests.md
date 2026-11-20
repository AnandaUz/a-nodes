---
description: Vitest unit and integration testing conventions
globs: "**/*.test.ts"
scope: "**/*.test.ts"
---

# Testing Directives

- **Language:** Test descriptions (`describe`, `it`, `test`) in Russian.
- **Vitest 5 CLI:** Use compact reporters (`--reporter=dot`); never use removed `--reporter=basic`.
- **Isolation & Speed:** No real network calls, no live MongoDB/dev-server dependency, no real `setTimeout` waits — use `vi.useFakeTimers()` and deterministic mocks.
- **DOM Environment:** Client tests run under `happy-dom`; clean up DOM/mocks in `afterEach` (`vi.restoreAllMocks()`, `vi.useRealTimers()`).
- **Packed Fields:** Assert state via model properties or typed helpers (`extractLIDFromS`, `unpackL`, `extractFlagsFromS`), not raw magic integers.
