# Audio Gallery v0.1.0 — implementation plan

## Shape
One repository, one always-on Linux host, two processes:

| Process | Role | Network |
| --- | --- | --- |
| `audio-gallery-api` (Fastify, Node 22) | Identity, upload protocol, SQLite transactions, media ranges, static build | Loopback `127.0.0.1:4317` only |
| `audio-gallery-worker` (Node 22 + FFmpeg) | Validation, decoding, AAC listening copies, lease-based jobs | None (`PrivateNetwork=yes`; decoders also `unshare --net`) |

Browsers (Windows desktop, iPhone) reach the API only through **Tailscale Serve HTTPS** on the same host.

## Trust boundary
- The only identity source is a single `Tailscale-User-Login` header that Tailscale Serve injects. The API binds to loopback, trusts no forwarded headers (`trustProxy: false`), and rejects absent, repeated, malformed or different logins on **every** request, including `GET`, `HEAD` and ranges.
- Any local process could forge that header, so the host must run no untrusted tenants (see README).
- Writes additionally require exact `Origin`, `X-Gallery-Request: 1` and no cross-site `Sec-Fetch-Site`. Host is validated against `APP_ORIGIN`.
- Production refuses to start with missing or placeholder trust settings, a non-loopback bind, or development flags.
- Uploaded files are untrusted: header walk in our parser, then a full decode in a sandboxed, network-less, rlimited FFmpeg with fixed filenames and argument arrays.

## Durable paths (everything else is disposable)
```
$GALLERY_ROOT/db/gallery.sqlite (+ -wal, -shm)       metadata, notes, history   — WAL, synchronous=FULL
$GALLERY_ROOT/originals/<2 hex>/<revision>/source.wav immutable originals, 0440 — never deleted automatically
$GALLERY_ROOT/listen/<2 hex>/<revision>/<recipe>.m4a  immutable listening copies — regenerable
$GALLERY_ROOT/staging/<transfer>/                     resumable chunks           — removed after commit/expiry
$GALLERY_ROOT/work/<lease>/                           per-attempt encoder space  — wiped on worker start
$GALLERY_ROOT/orphans/                                unreferenced files set aside, never auto-deleted
```

## What survives what
| Event | Result |
| --- | --- |
| Browser closed after "saved" | Original and track are committed; worker continues. Safe to close. |
| Browser closed before "saved" | Transfer stays resumable for 24 h idle; reload offers "Choose file" with prefix verification. |
| API killed mid-chunk | Unrecorded chunk files are removed on start; client re-reads the offset and resends. |
| API killed after publishing original, before commit | Restart verifies the existing original against the chunk digests, then commits once (same reserved revision id). |
| Worker killed | Lease expires after 90 s; another attempt claims it. Stale workers cannot publish (lease check in every write). |
| Encoder fails 3 times | `preview_failed`; original remains downloadable; Retry in Edit file. |
| Host reboot | Units restart; WAV, notes and history are on disk with FULL sync. |
| Disk loss | Restore from the nightly backup (originals + online SQLite snapshot); previews regenerate. |

## Order of work (as executed)
1. Shared contracts, migration, upload protocol, WAV parser, worker → integration test of the vertical path on real audio over HTTP.
2. Protocol/rejection/replacement/conflict/security/recovery integration tests.
3. Web client (list, uploads, player, sheets) → Playwright acceptance path across two contexts.
4. Optics layer + calibration view, screenshots at 320/393/430/1440, fallbacks.
5. Load benchmark, latency, backup/restore drill, operator docs.
