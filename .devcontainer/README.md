# Development container

Open the repository in a Dev Containers compatible editor (VS Code, GitHub Codespaces or JetBrains Gateway) and choose **Reopen in Container**. The container uses Node.js 22 and, on first creation:

1. installs dependencies with `npm ci`;
2. copies `.env.example` to `.env.local` if it does not exist;
3. creates and migrates the SQLite database under `data/`.

Then run `npm run dev` and open http://localhost:9002. Keep that exact origin, because cookie-authenticated writes must match `APP_ORIGIN`. Registration stays closed until you set `FACTORYMIND_REGISTRATION_TOKEN` in `.env.local` (see the README section "Create the first account").

Run every offline check with `npm run test:all`. Browser tests need Chromium: `npx playwright install --with-deps chromium`, then `npm run test:e2e`.

To try the production container instead, use `docker compose up --build --wait` from the repository root on the host.
