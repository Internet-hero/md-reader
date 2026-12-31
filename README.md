# MD Reader

Минималистичный десктоп-ридер markdown для macOS на Tauri v2.

## Возможности

- Открытие `.md`-файлов: кнопка, ⌘O, drag-and-drop
- GitHub Flavored Markdown: таблицы, task-листы, зачёркивание
- Формулы LaTeX (KaTeX)
- Подсветка синтаксиса кода (highlight.js)

## Сборка

```bash
npm install
npm run tauri build
```

Артефакты: `src-tauri/target/release/bundle/macos/*.app` и
`.../bundle/dmg/*.dmg`.

## Разработка

```bash
npm run tauri dev
```

## Стек

Tauri 2 + Rust, Vite, markdown-it, KaTeX, highlight.js.
