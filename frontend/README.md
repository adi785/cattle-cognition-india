# Frontend

This directory contains the frontend application built with Vite, React, and TypeScript.

Quick start

1. Install dependencies

```bash
cd frontend
npm install
```

2. Run development server

```bash
npm run dev
```

3. Build for production

```bash
npm run build
```

Structure

- src/           — React source files
- public/        — static assets (icons, manifest)
- package.json   — project metadata & scripts
- vite.config.ts — Vite config

Notes

- Keep icon files in public/ so the app can reference them by path.
- If you need environment variables, create a .env in backend/ or in the frontend root depending on where they are used. Never commit secrets.
