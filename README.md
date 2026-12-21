# RenewRadar

> **Subscription & Renewal Management for Individuals & Small Teams**

[![CI](https://github.com/shivang-jindal/RenewRadar/actions/workflows/ci.yml/badge.svg)](https://github.com/shivang-jindal/RenewRadar/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-blue)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-18-61dafb)](https://react.dev/)
[![Express](https://img.shields.io/badge/Express-4-lightgrey)](https://expressjs.com/)
[![Drizzle ORM](https://img.shields.io/badge/Drizzle-ORM-brightgreen)](https://orm.drizzle.team/)

---

## Features

- **Subscriptions**: SaaS, licenses, warranties, domains, certifications
- **Flexible Recurrence**: Cron expressions + RRULE (RFC 5545)
- **Multi-Currency**: 30+ currencies, grouped and never converted without a rate source
- **Lifecycle**: Pause/resume with reminder re-planning, keep/review/downgrade/cancel decisions
- **Renewal Agenda**: Overdue, next 30 days and the rest of the 90-day horizon - one dated list, downloadable as CSV
- **Renewal Risk**: A 0-100 score per subscription from stored facts (charge proximity, trial conversion, open decisions, missed deadlines, price rises) with every factor explained
- **Cancel Before Charge**: A five-step checklist per upcoming auto-renewal, ticked steps stored per charge cycle, and an `.ics` export of the pending steps
- **Spend Insights**: Cadence split, per-currency ranking, six-month renewal forecast, price-change log
- **Reminders**: In-app + email rules with quiet hours, snooze and duplicate prevention
- **Budgets**: Monthly/yearly caps with threshold alerts, per currency
- **Attachments**: Invoices, contracts, receipts (metadata + private storage references)
- **Import/Export**: CSV import with preview, CSV export with formula-injection escaping
- **Calendar + Agenda Views**: Dated renewal list with `.ics` export
- **228 Tests**: API, domain, reminders, recurrence, money, CSV, import, insights, renewal safety (all passing)

---

## Quick Start

```bash
git clone https://github.com/shivang-jindal/RenewRadar.git
cd RenewRadar
npm install
npm run dev
```

Configure `.env` (copy `.env.example`):
```env
DATABASE_URL="postgresql://..."  # or omit for PGlite
ENCRYPTION_KEY="64-char-hex-key"
EMAIL_PROVIDER=disabled  # smtp | disabled | log
FIREBASE_PROJECT_ID=your-project  # enables Google sign-in (see below)
```

---

## Architecture

```
RenewRadar/
├── client/          # React 18 + Vite 6 + Tailwind v4
├── server/          # Express 4 + Drizzle ORM + PGlite
├── shared/          # Shared types, Zod schemas, recurrence
└── scripts/         # Dev, migration, verification
```

**Stack**: React 18 · Vite 6 · TypeScript · Tailwind v4 · React Router · TanStack Query  
**Backend**: Express 4 · Zod · Drizzle ORM · PGlite (embedded PostgreSQL)  
**Auth**: Google sign-in · server-verified Firebase ID tokens · HTTP-only session cookies  
**Recurrence**: RRULE (RFC 5545) + cron parser  
**Money**: Integer minor units, 30+ currencies, no float math  
**Jobs**: DB-backed queue (`FOR UPDATE SKIP LOCKED`) · separate worker

---

## Configuration

All settings via environment variables (see `.env.example`):

| Variable | Required | Description |
|----------|----------|-------------|
| `DATABASE_URL` | No | PostgreSQL URL (omit for embedded PGlite) |
| `ENCRYPTION_KEY` | For integrations | 64-char hex (32 bytes) used to encrypt stored credentials |
| `EMAIL_PROVIDER` | No | `smtp` \| `disabled` \| `log` (default `disabled`) |
| `FIREBASE_PROJECT_ID` | For Google sign-in | Firebase project id used to verify Google ID tokens |
| `VITE_FIREBASE_*` | For Google sign-in | Public Firebase web config read by the browser |

### Google sign-in

Google sign-in uses Firebase Authentication in the browser and verifies the
resulting ID token on the server against Google's published keys. No service
account or client secret is stored.

1. In the Firebase console, create a project and enable **Authentication -> Sign-in method -> Google**.
2. Add a web app, then put its public configuration in the repository `.env` (one root file, read by both the client and the server):

   ```bash
   VITE_FIREBASE_API_KEY=...
   VITE_FIREBASE_AUTH_DOMAIN=your-project.firebaseapp.com
   VITE_FIREBASE_PROJECT_ID=your-project
   VITE_FIREBASE_APP_ID=...
   FIREBASE_PROJECT_ID=your-project
   ```

3. Add `http://localhost:5173` and your production origin to **Authentication -> Settings -> Authorized domains**.

Vite reads these values at build time: restart the dev server or rebuild the
client after changing them.

**Google is the only sign-in method in the web app.** There is no registration
form, password form, "forgot password" page or reset link. An account is created
the first time someone signs in with Google and is matched by the verified email
address, so signing in again always reaches the same account.

With no Firebase values the button is disabled with a clear note and the API
refuses Google sign-in. The app does not pretend to offer another way in.

The password endpoints (`/auth/register`, `/auth/login`, `/auth/password/*`) are
kept for local seeding, the smoke script and the automated tests. The server
returns `404 NOT_FOUND` for them when `NODE_ENV=production`, so a deployed
instance has exactly one way in. Seed and run the demo against a development
server (`npm run db:seed && npm run dev`).

---

## Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Start dev servers (client + server) |
| `npm run build` | Production build |
| `npm run verify` | Typecheck + Lint + Test + Build |
| `npm test` | Unit/integration tests (223 passing) |
| `npm run db:generate` | Generate Drizzle migrations |
| `npm run db:migrate` | Run migrations |
| `npm run smoke` | Smoke test against running instance |

---

## Documentation

- [Renewal workflows](docs/RENEWAL_WORKFLOWS.md) - the status model, pause/resume, the renewal agenda and how spend insights are derived.

---

## Deployment

```bash
npm run build
# Deploy server/ + client/dist/ to your platform
```

Requires: Node 20+, PostgreSQL (or PGlite for embedded).

---

## License

MIT License - see [LICENSE](LICENSE)

---

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) • [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) • [SECURITY.md](SECURITY.md)

## Firebase

- **Project:** `nexhub-github` (all Nex sites share this project).
- **Hosting site:** https://renewradar-nex.web.app
- **Web app:** `RenewRadar` (`1:558198861790:web:c9f962ce8fcf1ec0c1b74f`).
- **Web config (public by design - the apiKey is not a secret):**
  ```js
  { apiKey: "AIzaSyARiystwHlevMcBQQRtmhn6ABlLz72Dzos", authDomain: "nexhub-github.firebaseapp.com",
    projectId: "nexhub-github", storageBucket: "nexhub-github.firebasestorage.app", messagingSenderId: "558198861790" }
  ```
- **Deploy:** `npm run build`, then `firebase deploy --only hosting:renewradar-nex --project nexhub-github`
  (requires `{ "hosting": { "site": "renewradar-nex", "public": "client/dist" } }` in `firebase.json`).
- **Authorized domains:** Firebase console -> Authentication -> Settings -> Authorized domains -> add `renewradar-nex.web.app`.
- **Project quota:** new Firebase projects cannot be created (the org is at its 9-project limit), so new products get another Hosting site inside an existing project.
