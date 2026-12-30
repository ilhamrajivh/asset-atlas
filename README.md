# Asset Atlas — Fixed Asset Register, Depreciation & Audit

Asset Atlas is a fixed-asset data entry console for finance and operations teams: every barcode, custodian, location, depreciation month and physical audit result lives in one register that reconciles. It was built to prove careful admin data entry at scale — messy spreadsheet import with an exact reconciliation report, a straight-line depreciation ledger, and barcode audit counts that always add up.

![Asset Atlas dashboard](docs/screenshots/dashboard.png)

## What it proves

- **A 3,500-asset register** across 8 categories and 6 locations: 3,304 live assets (2,955 active, 171 in maintenance, 178 idle) and 196 disposed, each with barcode, serial number, room and named custodian.
- **Depreciation that reconciles:** 134,947 monthly straight-line ledger rows. Gross cost Rp277.89B − accumulated depreciation Rp119.22B = book value Rp158.67B, and every asset row shows cost − accumulated = book value, never below residual value. December 2026 charge: Rp2.76B across 2,829 assets.
- **Physical audit by barcode:** cycle 2026-H2 scanned 3,200 of 3,304 live assets (96.9% coverage) — 2,977 found + 106 damaged + 117 missing = 3,200, exactly.
- **Messy import, exact report:** Indonesian headers, `Rp14.500.000` amounts, mixed date formats and duplicate codes are normalized and counted. The bundled sample reconciles as 7 rows in = 4 imported + 2 failed + 1 duplicate, and re-importing it imports nothing twice.
- **Maintenance queue:** 4,400 service jobs — 117 overdue, 1,257 upcoming, 3,026 completed.

## Screenshots

| Register | Physical audit |
| --- | --- |
| ![Asset register](docs/screenshots/register.png) | ![Physical audit](docs/screenshots/audit.png) |

| Import & export | Mobile |
| --- | --- |
| ![Import and export](docs/screenshots/import.png) | ![Mobile dashboard](docs/screenshots/mobile.png) |

## Features

- Dashboard: live assets, book value, monthly depreciation charge, audit coverage, cost by category, assets by location, 2026 depreciation trend.
- Asset register: search by code, barcode, name, serial or custodian; filter by category, location and status; server-side pagination.
- Asset detail: barcode label, cost / accumulated / book value / residual, depreciation history, movement history, audit and maintenance records.
- Transfers between locations and custodians, written to movement history.
- Straight-line depreciation ledger by period, with category breakdown; disposal stops depreciation at the disposal month (admin only).
- Barcode physical audit: scan by barcode or asset code, record found / damaged / missing, coverage and counts by result.
- Maintenance schedule: overdue and upcoming queues, complete jobs, schedule new jobs by asset code.
- Import CSV or XLSX with header aliases in English and Indonesian, Rp amount and mixed date normalization, duplicate detection, and an in = imported + failed + duplicate report.
- Export assets, depreciation, audit and maintenance to CSV or XLSX, formula-injection safe.
- Roles enforced on the server: operators register, transfer, scan and import; only admins dispose, delete or reset the demo workspace.
- Activity log for logins, creates, transfers, scans, imports, exports and resets.

## Quick start

Requires Node.js 22.5 or newer. No `npm install` — the app uses only the Node standard library (`node:http`, `node:sqlite`) plus a small built-in XLSX reader/writer.

```bash
npm start
# open http://127.0.0.1:4185
```

Demo accounts (fictional data, seeded automatically on first run):

- Admin: `admin@demo.example` / `admin123`
- Operator: `operator@demo.example` / `operator123`

Try the messy import with `samples/messy-asset-import.csv` from the Import & Export screen.

## Tests

```bash
npm test
```

58 API tests run against a scratch database: seed reconciliation (status counts, book value = gross cost − accumulated, audit counts), depreciation invariants (straight-line charge, accumulated cap, residual floor), role enforcement, transfer and disposal, barcode scan, maintenance, messy CSV/XLSX import reconciliation and idempotency, formula-safe export, and demo reset.

## How the numbers reconcile

- Status counts: 2,955 active + 171 maintenance + 178 idle + 196 disposed = 3,500 assets.
- Book value: Rp277,894,137,000 gross cost − Rp119,220,289,237 accumulated depreciation = Rp158,673,847,763 book value (live assets).
- Audit 2026-H2: 2,977 found + 106 damaged + 117 missing = 3,200 scanned of 3,304 live assets.
- Maintenance: 117 overdue + 1,257 upcoming + 3,026 completed = 4,400 jobs.
- Import sample: 7 rows in = 4 imported + 2 failed + 1 duplicate.

## Data note

All assets, custodians, serial numbers and amounts are fictional demo data generated deterministically on first run. No real company or personal data is included.

## Tech

Node.js standard library only: `node:http` server, `node:sqlite` database, vanilla HTML/CSS/JavaScript front end, built-in XLSX reader/writer. Money is stored as integer rupiah.

## License

MIT. See [LICENSE](LICENSE).
