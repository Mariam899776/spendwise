# SpendWise — Personal Expense Tracker

A full-stack expense tracker: record income and spending, watch monthly budgets, see where the money goes on live charts, and export everything to a real Excel workbook.

**Live demo:** _deployed on Railway — see the link in the repo's About section._
**Stack:** Node.js (built-in HTTP server + built-in SQLite) · Vanilla JS frontend · Hand-drawn Canvas charts · Zero npm dependencies.

---

## Features

- **Dashboard** — income / expenses / net savings / savings-rate cards for the selected month, a category donut, a 6-month income-vs-expenses bar chart, and a cumulative daily-spending area chart.
- **Transactions** — add, edit, delete; filter by type, category, free-text note search; paginated.
- **Budgets** — per-category monthly caps with progress bars that turn red when overspent, plus a "budget watch" panel on the dashboard.
- **Excel export** — one click downloads a real `.xlsx` (Transactions / By Category / Monthly Summary sheets) generated on the server.
- **Categories** — custom income/expense categories with colors; duplicates and deleting in-use categories are rejected.
- **Multi-currency display** — EGP, USD, EUR, SAR.
- **Dark mode** — follows system preference, toggle persisted in `localStorage`.
- **Demo mode** — ships with 6 months of realistic sample data and a one-click "reset demo data".
- **Admin page** — at `/admin.html`: first-run password setup (the first password entered becomes the admin password, stored PBKDF2-SHA256 hashed with 120k iterations), session tokens, login rate limiting (10 attempts / 5 min / IP), all-time stats, latest transactions across all months, per-row delete, demo reset, and a double-confirmed wipe.

## Why zero dependencies?

Everything below is implemented from scratch on purpose — each one is a design decision worth asking about in an interview:

| Piece | Implementation |
| --- | --- |
| Database | `node:sqlite` (`DatabaseSync`) with WAL mode, foreign keys, indexes |
| `.xlsx` export | Hand-rolled OOXML writer: ZIP container (stored entries + CRC-32), inline strings, styled header row, money number format |
| Charts | Hand-drawn on `<canvas>`: donut, grouped bars, cumulative area — no chart library |
| HTTP server | `node:http` with routing, JSON body parsing, gzip compression, static file caching |
| Safety | Per-IP mutation rate limiting, security headers, path-traversal guard, server-side validation, parameterized SQL |
| Money | Stored as integer **cents** — never floats |

## Project layout

```
src/
  server.js   HTTP server, JSON API, rate limiting, static hosting
  db.js       SQLite schema, default categories, demo seeding
  xlsx.js     dependency-free .xlsx writer (ZIP + CRC32 + OOXML)
public/
  index.html  single-page UI (Dashboard / Transactions / Budgets)
  app.js      state, API client, canvas chart rendering
  styles.css  light/dark theme, responsive layout
test/
  api.test.js  end-to-end API tests (spin up the real server)
  xlsx.test.js ZIP/CRC32/XML correctness tests
```

## Run it

Requires Node.js **22.5+** (for built-in `node:sqlite`). No `npm install` needed — there are no dependencies.

```bash
npm start          # serves on http://localhost:3000
npm test           # runs the full test suite
```

Environment variables:

| Var | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `DB_PATH` | `data/spendwise.db` | SQLite file location |
| `SEED_DEMO` | `1` | Set to `0` to start with an empty database |

## API

| Method | Endpoint | Description |
| --- | --- | --- |
| GET | `/api/bootstrap` | Categories, months with data, currency, current month |
| GET | `/api/summary?month=YYYY-MM` | Totals, per-category breakdown, daily series, budget status |
| GET | `/api/trends` | Last 6 months of income vs expenses |
| GET | `/api/transactions?month=&type=&category=&q=&page=` | Filtered, paginated transactions |
| POST | `/api/transactions` | Create (`type`, `amount`, `category_id`, `date`, `note`, `method`) |
| PUT / DELETE | `/api/transactions/:id` | Update / remove |
| POST | `/api/categories` | Create category |
| DELETE | `/api/categories/:id` | Remove (only when unused) |
| PUT | `/api/budgets` | Set/clear a monthly category budget |
| PUT | `/api/settings` | Update currency |
| GET/POST | `/api/admin/state` · `/api/admin/login` · `/api/admin/logout` | Admin auth (first-run sets password) |
| GET | `/api/admin/stats` · `/api/admin/transactions` | Admin data (Bearer token) |
| DELETE | `/api/admin/transactions/:id` | Admin delete |
| POST | `/api/admin/wipe` | Delete all transactions + budgets |
| GET | `/api/export.xlsx?month=` | Download the Excel report |
| POST | `/api/demo/reset` | Restore demo data |

## Tests

`npm test` runs 18 tests covering: CRC-32 against zlib's reference implementation, ZIP signatures, XML escaping, CRUD round-trips, validation failures, budget over-spend math, the Excel endpoint, demo reset, security headers, and path traversal.
