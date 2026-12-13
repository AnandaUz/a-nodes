# Улучшения и советы (2026-12-12)

- [ ] `[P3][S]` Последние 6 коммитов в `git log` имеют односимвольное сообщение `+` (`8d204b4`..`a1db4f4`): использовать `!коммит` (Conventional Commits) для читаемой истории и упрощения `git bisect`.
- [ ] `[P3][S]` Разовые миграционные скрипты в `server/src/scripts/` (`loadToBase.ts`, `migrate_pages_ui.ts`, `migration.ts`, `migrate_unset_out.ts`, `clearTrash.ts`) дают 20 из 28 `console.log` в репозитории: заархивировать неактуальные или вынести из `server/src/`.
- [ ] `[P3][S]` В Windows PowerShell с ограниченной ExecutionPolicy вызов `npm` падает на `npm.ps1` (работает `npm.cmd`): при необходимости зафиксировать `Set-ExecutionPolicy RemoteSigned -Scope CurrentUser` или использовать `npm.cmd` в локальных скриптах.
