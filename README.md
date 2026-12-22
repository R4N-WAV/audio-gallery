# Audio Gallery

A private, self-hosted archive for bounces. Drop WAVs on the desktop. The server keeps every original byte-for-byte and makes a small AAC listening copy. Then open the same private address on your phone to listen, seek, comment and download the untouched WAV.

**Version:** 0.1.0 · **Stack:** TypeScript (strict), React 19 + Vite 8, Fastify 5 on Node 22 LTS, SQLite (better-sqlite3, WAL), FFmpeg/ffprobe, Tailscale Serve.

The browser is only a client. The server owns every file, note and date. There are two separate signals:

- **Saved:** the original is durably on the server. At that point you can close the desktop.
- **Ready:** the listening copy is playable.

---

## Two ways to run it

| | **Serverless (GitHub Pages + your Backblaze B2 bucket)** | **Self-hosted server** |
| --- | --- | --- |
| What you run | Nothing. The site is static; recordings live in your own private B2 bucket. | An always-on Linux host + Tailscale on each device |
| Build | `npm run build:pages` → `dist/pages` (published on the `gh-pages` branch) | `npm run build` (details below) |
| Listening copy | Made by the uploading browser (its own AAC encoder, or a bundled WebAssembly one). Until then the original WAV streams. | Made by the server's FFmpeg worker |
| Sync | Append-only change log in the bucket; devices poll every 60 s and on focus | Server database |

### Serverless setup (one time)

1. Create a free Backblaze account and a **private** B2 bucket (e.g. in EU Central). Note its **S3 endpoint** (e.g. `s3.eu-central-003.backblazeb2.com`).
2. Bucket Settings → **CORS rules** → *Share everything in this bucket with one origin* → `https://r4n-wav.github.io` (S3-compatible API).
3. Application Keys → **Add a New Application Key**, restricted to that bucket, Read and Write. Copy the `keyID` and `applicationKey` (shown once).
4. Open the gallery on the desktop, enter endpoint, bucket, keyID and applicationKey, and press **Connect**.
5. **Choose a gallery password.** Press **Open GitHub** (the encrypted sign-in file is already filled in), then **Commit changes**. The gallery confirms when it is live, and shows a reminder until then.
6. Phone and any other device: open the site and **sign in with the password**.

The storage key is encrypted in the browser (PBKDF2-SHA256, 600 000 iterations → AES-256-GCM) and only the ciphertext (`vault.json`) is published next to the site. The password is what protects the recordings: it must be at least 8 characters, and a short sentence is ideal. Change it any time from Filters → Display → Devices and sign-in. `scripts/deploy-pages.sh` republishes the site while keeping `vault.json`. B2's free tier covers 10 GB of storage; the app polls sparingly to stay within the free daily request allowance.

For instant playback, each signed-in browser keeps recently listed and upcoming recordings on the device (up to 400 MB, oldest removed first). Signing out deletes them.

Test the serverless build locally against an in-memory S3 stand-in that verifies every signature: `npm run test:e2e:b2`.

---

## Requirements

| Thing | Version used here | Notes |
| --- | --- | --- |
| Linux host, always on, persistent local disk | any systemd distro | Home server or private VPS. **Not** a network share for the database. |
| Node.js | 22.12+ (tested 22.23) | `engines` pins `>=22.12 <23` |
| FFmpeg + ffprobe | tested 6.1.1 (Ubuntu) | Needs the native `aac` encoder: `ffmpeg -h encoder=aac` |
| util-linux `prlimit`, `unshare` | standard | Decoder rlimits and the no-network sandbox |
| Tailscale | current | On the host, the desktop and the phone, all signed in as the owner |

## Install, build and test (local)

Run these from the repository root.

```bash
npm ci
```

```bash
npm run check
```

`npm run check` runs typecheck, lint, the unit and integration tests (real FFmpeg, real HTTP) and the production build.

```bash
npx playwright test --trace off
```

That runs the browser suite (Chromium) against the production build. WebKit is opt-in with `WITH_WEBKIT=1` where the WebKit browser is installed.

Test fixtures are sine tones and crafted edge-case WAVs that `npm run fixtures` generates locally. Real music is never committed: `*.wav` is ignored.

## Run locally (development)

```bash
npm run dev
```

This starts the API, the worker and Vite on loopback only. The disposable data root is `.data/dev`, and requests come from a fixture owner. Open <http://127.0.0.1:5173>. The optics calibration view is at <http://127.0.0.1:5173/?calibrate>. It exists only in development builds.

To run the production build locally on a throwaway root (this is what the browser tests use):

```bash
npm run build && node scripts/e2e-server.mjs
```

Then open <http://127.0.0.1:4417>.

Development and test modes are refused when `NODE_ENV=production`.

## Configuration

Copy `.env.example` to `/etc/audio-gallery/env` and fill it in. It holds placeholders only.

| Variable | Meaning |
| --- | --- |
| `GALLERY_MODE` | `production` (default). `development`/`test` use a fixture user and are loopback-only. |
| `APP_ORIGIN` | Exact `https://<host>.<tailnet>.ts.net` origin that Tailscale Serve presents. |
| `OWNER_LOGIN` | Your exact Tailscale login. Every other identity is refused. |
| `GALLERY_ROOT` | Absolute data root, e.g. `/srv/audio-gallery`. Keep test and production roots separate. |
| `LIBRARY_TZ` | `Europe/Oslo`. Dates are entered and shown in this zone on every device. |
| `BIND_HOST`, `PORT` | Must be loopback; default `127.0.0.1:4317`. |
| `MAX_SOURCE_BYTES` | 1 GiB. Also caps 96 kHz float stereo at about 23 minutes. |
| `MAX_DURATION_SECONDS` | 3600 |
| `CHUNK_BYTES` | 8 MiB upload chunk |
| `MIN_FREE_BYTES` | 5 GiB kept free. Below that, uploads get HTTP 507; playback continues. |
| `ENCODER_CONCURRENCY` | 1 |
| `ENCODE_DEADLINE_SECONDS` | 900 per decoder/encoder step |
| `DECODER_SANDBOX` | `unshare` (decoders run in a new user and network namespace) or `none` when systemd's `PrivateNetwork=yes` already isolates the worker |

## Production deployment (one Linux host)

Nothing here buys anything or opens a public port.

1. **Service user and paths.**

   ```bash
   sudo useradd --system --home /nonexistent --shell /usr/sbin/nologin audiogallery
   ```

   ```bash
   sudo install -d -o audiogallery -g audiogallery -m 0700 /srv/audio-gallery
   ```

   Put the built repository at `/opt/audio-gallery`, owned by root and read-only to the service. Build it with `npm ci && npm run build && npm prune --omit=dev`.

2. **Configuration.** Write `/etc/audio-gallery/env` from `.env.example` (mode 0640, group `audiogallery`).

3. **Migrate explicitly.** Production never migrates silently; it refuses to start while a migration is pending. Back up first if there is existing data.

   ```bash
   sudo systemd-run --wait --pipe --uid=audiogallery -p EnvironmentFile=/etc/audio-gallery/env -p WorkingDirectory=/opt/audio-gallery /usr/bin/node dist/server/server/migrate-cli.js
   ```

   Add `--dry-run` at the end to list pending migrations without applying them.

4. **Units.** Copy `ops/systemd/*.service` and `*.timer` to `/etc/systemd/system/`. Adjust the backup destination, then:

   ```bash
   sudo systemctl daemon-reload && sudo systemctl enable --now audio-gallery-api audio-gallery-worker audio-gallery-backup.timer
   ```

   The API unit uses read-only code, writes only to the data root, and has `UMask=0077`. The worker unit has `PrivateNetwork=yes` and memory and task caps. Both restart on failure and have rate-limited logs.

5. **Tailscale Serve** (on the same host). First look at what is already configured, and keep any existing routes:

   ```bash
   tailscale serve status
   ```

   ```bash
   tailscale serve --help
   ```

   If this host is dedicated to the gallery and the help confirms the syntax:

   ```bash
   sudo tailscale serve --bg http://127.0.0.1:4317
   ```

   Verify HTTPS certificates are enabled for the tailnet. Set `APP_ORIGIN` to the exact URL `tailscale serve status` shows. Choose a host name that reveals no song names. Do **not** use Funnel.

6. **Tailnet policy.** Don't rely on the default policy. Grant only your own login access to this host on 443. An example grant with placeholders follows; check it against your tailnet's policy syntax before applying:

   ```json
   { "grants": [ { "src": ["owner@example.com"], "dst": ["tag:audio-gallery"], "ip": ["443"] } ] }
   ```

7. **Verify denial.** From a device signed in as a *different* tailnet user, the gallery must answer 403. From your own device it must load.

**Host trust.** The API trusts the `Tailscale-User-Login` header that Serve injects on loopback. Any local process could forge that header, so run the gallery on a host with no untrusted users or containers, and never publish the API port through a container port mapping.

## Connect the desktop and the phone

1. Install Tailscale on the Windows desktop and the iPhone, and sign in with the **same owner account** (`OWNER_LOGIN`).
2. Keep Tailscale connected (on iOS the VPN toggle must be on).
3. Open `APP_ORIGIN` in the browser on both devices. On iPhone, Share → *Add to Home Screen* gives it a full-screen icon.
4. Desktop: drag WAVs anywhere onto the page, or press **+**. When the upload area says **"Safe to close this page"**, the originals are on the server and you can close the browser or shut the desktop down.
5. Phone: tap a title to play. Use ⋯ for **Comments**, **Download** (the original WAV; on iPhone choose *Save to Files*) or **Edit file**.

## Where the audio lives

```
/srv/audio-gallery/originals/<2 hex>/<revision-id>/source.wav   exact bytes you uploaded (mode 0440)
/srv/audio-gallery/listen/<2 hex>/<revision-id>/aac-v1.m4a      listening copy (regenerable)
/srv/audio-gallery/db/gallery.sqlite                            titles, dates, notes, version history
```

Renaming a track never renames files. Downloads use the original file name.

## Backup and restore

**Backup** (the nightly timer runs this; you can also run it by hand):

```bash
node ops/backup.mjs /srv/audio-gallery /mnt/gallery-backup
```

It takes an online SQLite backup (safe while WAL is active), copies each verified original once into a shared store, and writes a SHA-256 manifest per snapshot. Point the destination at an **encrypted, access-controlled volume on a different machine or disk**, for example an encrypted USB disk, or a restic or borg repository that syncs that directory offsite. Retention suggestion: 7 daily and 4 weekly snapshot folders. Confirm the space and prune manually; nothing prunes originals automatically.

**Restore drill** (with services stopped, into an empty directory):

```bash
node ops/restore.mjs /mnt/gallery-backup /srv/audio-gallery-restore
```

The restore verifies manifest hashes, `integrity_check`, `foreign_key_check` and every verified original. It also resets transient jobs and transfers. Then start the API and worker with `GALLERY_ROOT=/srv/audio-gallery-restore` and `PORT=4318`; the worker regenerates the listening copies. Compare the counts, download one original and compare its SHA-256, and seek a regenerated stream. To switch over, stop the units, point `GALLERY_ROOT` at the restored root and start them again. To roll back, point it at the old root.

A nightly backup means up to about a day of new uploads is exposed until the next run. "Saved" in the app means saved on the server, not backed up offsite.

## Formats

v0.1 accepts **WAV only**: 16/24/32-bit integer PCM or 32-bit float, mono or stereo, 8–192 kHz, including WAVE_FORMAT_EXTENSIBLE. RF64, 8-bit, 64-bit float and more than two channels are refused with a clear reason. FLAC, MP3 and AAC are not accepted until each has a tested parser.

## Repository map

```
src/shared   DTOs, error codes, text/search keys, Oslo time, sort/filter, range parser
src/server   config, identity/CSRF/CSP, upload protocol, library API, media ranges, migrations runner
src/worker   RIFF parser, sandboxed FFmpeg runner, validation, AAC encode + verify, leases
src/web      React client: list, upload controller, player, sheets, optics layer
migrations   SQL migrations
ops          systemd units, backup.mjs, restore.mjs
scripts      dev runner, e2e server, fixture generator, metadata seeder
tests        unit, integration (real FFmpeg/HTTP), e2e (Playwright)
docs         PLAN, CHECKLIST, HANDOFF, screenshots
```
