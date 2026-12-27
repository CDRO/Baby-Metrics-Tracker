# Baby Metrics Tracker (Babytagebuch)

A small self-hosted diary for a baby's first weeks. One entry holds a time and any
of these data points, none of them mandatory:

- feeding (left / right)
- urine, stool
- fell asleep / woke up
- temperature, weight, height
- a note, which can be marked as a highlight or as important

The app shows a dashboard (daily rhythm, feeds, diapers, sleep, weight, temperature,
height), a history of all entries, a diary ("Tagebuch") that lists only the entries with a
note and can be filtered by mark, and exports CSV or JSON. A "Tools" tab holds small helpers; the first is a breath
counter that counts taps for 60 seconds and saves the result as a note. The interface is
in German.

## How it is built

| Part | What it is |
|---|---|
| `frontend/` | Plain HTML, CSS and JavaScript. No libraries, no build step, no external requests. |
| `backend/` | Go, standard library `net/http` only. The one dependency is the PostgreSQL driver `pgx`. |
| Database | PostgreSQL. The schema is in `backend/schema.sql` and is applied on every start. |

The browser is always the first place an entry is stored (`localStorage`). From there
it is sent to the server. If the server cannot be reached, entries stay in the browser,
the header shows `Offline · n offen`, and they are uploaded when the connection is back.
A service worker keeps a copy of the page, so the diary also opens without a connection.
If the database is ever empty or replaced, each browser uploads its full copy again.

When two devices change the same entry, the later change wins.

**The app has no login.** Anyone who can reach it can read and change the data. Run it
only where access is already restricted, for example inside a tailnet as described below.

## Run it

Requirements: Docker with Compose v2.24 or newer.

```sh
cp example.env .env          # set POSTGRES_PASSWORD
docker compose up -d --build
```

The diary is then at <http://localhost:8080>. By default it is published on `127.0.0.1`
only; change `APP_BIND` and `APP_PORT` in `.env` if you need something else.

## Run it behind Tailscale

`docker-compose.tailscale.yml` adds a Tailscale sidecar that serves the app over HTTPS
inside your tailnet. The app is then not published on a host port at all.

1. In the Tailscale admin console, enable **MagicDNS** and **HTTPS certificates** (DNS page).
2. Create an auth key (Settings → Keys). Make it reusable and not ephemeral.
3. Prepare the configuration:

   ```sh
   cp example.env .env                                    # set POSTGRES_PASSWORD and TS_AUTHKEY
   cp tailscale/example.serve.json tailscale/serve.json   # works as is
   ```

4. Start:

   ```sh
   docker compose -f docker-compose.yml -f docker-compose.tailscale.yml up -d --build
   ```

The diary is then at `https://<TS_HOSTNAME>.<your-tailnet>.ts.net`. The first request can
take a few seconds while Tailscale fetches the certificate.

Notes:

- `tailscale/serve.json` proxies HTTPS on port 443 to the app on `127.0.0.1:8080`. Funnel
  (public internet access) is switched off in it. Leave it off: the app has no login.
- The sidecar uses userspace networking, so it needs no `/dev/net/tun` and no extra capabilities.
- With an OAuth client secret instead of an auth key, set
  `TS_EXTRA_ARGS=--advertise-tags=tag:<your-tag>` in `.env`.
- Who may open the diary is decided by your tailnet's access controls.

## Example files

Files named `example.*` are templates. Copy them and edit the copy; the copies are in
`.gitignore`.

| Template | Copy to | Purpose |
|---|---|---|
| `example.env` | `.env` | Database credentials, port, Tailscale auth key and hostname |
| `tailscale/example.serve.json` | `tailscale/serve.json` | Tailscale Serve configuration |

## Configuration of the backend

| Variable | Default | Meaning |
|---|---|---|
| `LISTEN_ADDR` | `:8080` | Address the server listens on |
| `STATIC_DIR` | `./frontend` (`/app/frontend` in the image) | Folder with the frontend files |
| `DATABASE_URL` | empty | PostgreSQL connection URL. If empty, the standard `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`, `PGSSLMODE` variables are used. |

Any PostgreSQL server works; point these variables at it and drop the `db` service.

## API

| Request | What it does |
|---|---|
| `POST /api/sync` | Body `{"since": <rev>, "entries": [...], "baby": {...}}`. Stores the entries and returns everything changed after revision `since`. |
| `GET /api/sync?since=<rev>` | Read-only variant. `since=0` returns everything, useful for scripts. |
| `GET /api/health` | `200` when the database answers, otherwise `503`. |

An entry looks like this; times are milliseconds since 1970 (UTC):

```json
{ "id": "mjx3k2a1-4f9z0q", "ts": 1798275600000, "created": 1798275600000, "updated": 1798275600000,
  "deleted": false, "left": true, "right": false, "urine": true, "stool": false,
  "sleep": null, "temp": 37.2, "weight": 3450, "height": null, "note": "", "mark": null }
```

`sleep` is `"start"` (fell asleep), `"end"` (woke up) or `null`. `mark` flags the note as
`"highlight"` or `"important"`, or is `null`; it is dropped when the note is empty. Entries that fail
validation are skipped and their ids come back in `rejected`.

## Working with the data

The view `entry_log` shows entries with real timestamps and without deleted ones:

```sh
docker compose exec db psql -U babytracker -d babytracker \
  -c "SELECT at, feed_left, feed_right, urine, stool, sleep, temperature_c, weight_g FROM entry_log ORDER BY at DESC LIMIT 20"
```

Backup and restore:

```sh
docker compose exec db pg_dump -U babytracker babytracker > backup.sql
docker compose exec -T db psql -U babytracker -d babytracker < backup.sql
```

To move data in from another browser or an earlier version of the diary, export JSON
there (tab **Daten**) and read it in under **Sicherung einlesen**.

## Development

```sh
cd backend
go test ./...
DATABASE_URL=postgres://user:password@localhost:5432/babytracker?sslmode=disable \
  STATIC_DIR=../frontend go run .
```

The frontend needs no build: edit the files in `frontend/` and reload.
