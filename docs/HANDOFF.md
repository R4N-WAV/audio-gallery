# Audio Gallery v0.1.0 — handoff

**State:** a completed, tested **local build**. It is **not yet a reachable deployment**: nothing has been installed on your always-on host or put behind Tailscale Serve, because that needs your host, tailnet and login. Follow *Production deployment* in the README.

**Is it safe to close the desktop after upload?** Yes, once the upload area says **"Safe to close this page"**. At that point every original is fsynced on the server and committed in SQLite, and the listening copies are made by the server's worker. Before that, a warning appears if you try to leave, and an interrupted upload resumes after you choose the same file again (its bytes are verified against the received chunks). Note that "saved" means saved on the server. Offsite protection only starts after you configure a backup destination and run a restore drill.

## Commands

```bash
npm ci
```

```bash
npm run check
```

```bash
npx playwright test --trace off
```

```bash
npm run dev
```

The production install, migration, Tailscale Serve, backup and restore steps are in the README.

## Measured results (this environment)

Environment: Linux VM with 4 vCPU and 15 GB RAM, Node 22.23.5, FFmpeg 6.1.1-3ubuntu5, SQLite 3.54.1 (better-sqlite3 13.2.0), Chromium headless shell (Playwright 1.63.0), loopback HTTP. Commit: see `git log`.

| Check | Result |
| --- | --- |
| Vitest unit + integration (real FFmpeg, real HTTP) | **87 / 87 passed** |
| Playwright Chromium e2e (production build) | **14 / 14 passed** |
| Typecheck, ESLint, production build | clean |
| Formats through the full path | PCM16 44.1 mono · PCM24 48/88.2/192 stereo · PCM32 44.1 · float32 96 · float32 over-unity with LIST/JUNK/cue/bext · extensible PCM24 · 22.05 mono · silence + transient. All originals are hash-identical on download. |
| Tap → `playing` event, 20 trials, 10 Mb/s + 80 ms RTT emulated | cold p50 122 ms / **p95 125 ms**; warm p95 125 ms (target < 1.5 s) |
| Tap → visual "now playing" | ≤ 5 ms (target < 100 ms) |
| Gallery discovery (load → first row) at that profile | p95 780 ms (target < 12 s) |
| Processing speed | 300 s of 96 kHz float32 stereo (230 MB): validate 3.8 s + encode/verify 10.9 s = **0.049 s per source second**, worker 85 MB RSS. A 1 GiB source should take about 70 s against the 15-minute deadline. |
| Index size | 1 000 tracks: 65 kB gzip, first row 257 ms. 10 000 tracks: 650 kB gzip (below the 2 MiB pagination trigger), first row 301 ms. 60 rows mounted. |
| Longest main-thread task, 10 k rows, fast scroll + search keystroke | 109 ms (search filters all 10 k in memory). Scroll alone produced no long task. |
| Contrast (WCAG, linearised sRGB) | Title 16.9:1. Secondary text ≥ 6.2:1 on the worst lifted surface. Controls ≥ 3.7:1. |

A `playing` event is a proxy for audible start, not acoustic latency. These numbers come from loopback with emulated throttling, **not** from a phone over cellular.

## Screenshots (`docs/screenshots`, device scale 2)

- `list-{320,393,430,1440}.png` and `playing-*.png`: list and transport at the required widths.
- `end-of-list-*.png`: the final row clears the transport and safe area.
- `menu-*.png` (menu over a long Tamil title), `comments-*.png`, `edit-*.png`, `filters-*.png`.
- `landscape-852.png`, `zoom-200.png`, `opaque-393.png` (opaque setting with more-contrast and reduced motion).
- `calibrate-grid-optics-{on,off}.png` and `calibrate-near-black-optics-on.png`, each with an `-83px` crop: the SAMPLE calibration. Over the 24 px grid, lines bend only inside the rim band and centres stay calm. There is no continuous outline and no RGB split.

## What was decided (beyond the brief)

- **WAV only in v0.1.** FLAC, MP3 and M4A stay out until each has a tested parser. The accept list, server check, parser and README agree.
- **RF64 is refused** with an explicit message (WAV over 4 GB is above the 1 GiB cap anyway).
- **Replacements:** a rename on another device during processing makes the new file an explicit *conflict*. Edit file then offers "Use new file with those edits", "Use new file, keep current details" or "Keep current file". Nothing is overwritten silently.
- **Rejected uploads** never appear in the list. They show in the upload area with the reason (including on other devices, for 7 days) and a "Choose another file" action.
- **Time entry** uses a 24-hour text field (HH:MM), because the native time input follows the OS locale (it showed AM/PM in testing). The date uses the native picker.
- **Sort** can be preset with `?sort=oldest` (and similar). Search text never goes into URLs or logs.
- **Optics:** a single pointer-inert WebGL layer paints only the rim band of the floating controls (search, sort, filters, +, transport). It renders only on scroll, resize or state changes, with no idle loop. It turns itself off on context loss, missing WebGL or sustained frame pressure, and under the **Opaque controls** setting (Filters → Display).
- **Lock screen:** Filters → Display → "Hide song titles on the lock screen" replaces Media Session metadata with a generic title.

## Outstanding constraints and pending checks

| Item | Status | Narrow next action |
| --- | --- | --- |
| Real deployment behind Tailscale Serve (identity header, ranges through the proxy, 403 for a different tailnet user) | Pending: needs your host and tailnet | README steps 1–7; then load from a second tailnet identity and confirm 403 |
| iPhone Safari: playback, seek, lock screen, Bluetooth, call interruption, route change, Files download, keyboard over the comment composer, safe area | Pending: needs a physical phone | Run the morning path on the phone over cellular with Tailscale on; record iOS version and results here |
| WebKit automation | Not run: the WebKit browser is not installed here | `WITH_WEBKIT=1 npx playwright test` where it is installed |
| Offsite backup | Script and drill are tested locally; no destination is configured | Mount an encrypted destination on another machine or disk, enable `audio-gallery-backup.timer`, run one restore drill |
| Decoder sandbox in production | The worker unit uses `PrivateNetwork=yes` and `prlimit`. `DECODER_SANDBOX=unshare` was tested here; it needs unprivileged user namespaces on the host. | Keep `DECODER_SANDBOX=none` under the provided unit, or enable user namespaces and use `unshare` |
| Search at 10 k+ tracks | 109 ms worst task | If the library grows past about 10 k, move filtering server-side with cursor pagination (the indexes exist) |
| Maker's mark | Not used: no asset was present | Add only if the real asset is supplied |
| Comment search across bodies | Not implemented: optional in the pack | — |
| Waveform | Not implemented: not required in v0.1 | — |

**Test environment quirk (not an app issue):** headless Chromium here drops files from `setInputFiles` when the *path* contains non-ASCII characters. The e2e tests therefore pass Tamil and Norwegian file names as in-memory payloads with their real names.
