# Editor

A VS Code-style code editor (Monaco + Electron) with **Stealth Type**.

## Stealth Type
1. Write a comment describing what you want, e.g. `// express server with a /health route`.
2. Press **Enter** (or Ctrl+Enter). A tiny dot appears in the status bar while the AI works.
3. Mash any keys: the generated code types itself, one character per keypress.
4. **Esc** stops it. **Ctrl+Shift+H** minimizes the window.

When it finishes, pop-ups offer to create missing files and "install" missing packages.

## AI
Open Settings (gear icon): sign in with your own Cogni (Dwenlite) account, or paste an Anthropic API key. Stored locally only.

## Get the .exe
Actions tab -> **Build Editor.exe** -> Run workflow -> download the `Editor-exe` artifact. (Pushing a tag like `v1.0.0` also attaches it to a Release.) It is a portable exe: no installer, no admin rights.

## Run from source
`npm install && npm start`

## Notes files
Any `.md` file in your workspace (up to 3 folders deep) is sent to the AI as project notes, so you can describe what you're building once and keep typing `//` comments.

## Continue and delete
- A bare `//` followed by Enter continues the code from where the file leaves off.
- If you delete text that Stealth Type typed, the next keys type that same text again instead of skipping ahead.
