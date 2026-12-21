# Requirement → test checklist

Automated unless marked **manual**. Vitest files are under `tests/unit` and `tests/integration`; Playwright under `tests/e2e`.

| Requirement | Evidence | Status |
| --- | --- | --- |
| Clean install, blank volume, repeatable migrations | `security.test.ts › migrations` | ✅ |
| Production refuses missing/placeholder trust settings, non-loopback bind, dev flags | `security.test.ts › configuration refusals` | ✅ |
| Only the exact Tailscale login; absent/repeated/malformed/different denied before content, incl. media + Range | `security.test.ts › production identity boundary` | ✅ |
| Writes need exact Origin + marker header; cross-site fetch refused; host validated | `security.test.ts` | ✅ |
| CSP self-only, no framing, nosniff, no-referrer, private no-store | `security.test.ts`; CSP blocked injected inline style in `visual.spec.ts` | ✅ |
| PCM16/24/32 and float32, mono/stereo, 22.05/44.1/48/88.2/96/192 kHz, WAVE_FORMAT_EXTENSIBLE | `vertical.test.ts` (10 real fixtures) | ✅ |
| LIST/bext/cue/JUNK (odd, padded) skipped; never assumes 44-byte header | `wav.test.ts` | ✅ |
| Reject empty, truncated, non-WAV, multichannel, RF64, partial frame, NaN floats, over-length | `wav.test.ts`, `protocol.test.ts › mixed batch` | ✅ |
| Over-unity float kept bit-exact with a warning | `vertical.test.ts` (hash + warning) | ✅ |
| AAC-LC M4A, 256k stereo / 128k mono, rate policy, faststart (moov before mdat), full decode, duration tolerance | `vertical.test.ts` recipe check; `pipeline.ts` verification | ✅ |
| Upload protocol: C−1, C, C+1; duplicate chunk; gap; wrong size/digest; key reuse; expiry 410; cancel only uncommitted | `protocol.test.ts` | ✅ |
| Lost acknowledgment after final commit returns same result, no second track | `protocol.test.ts` | ✅ |
| Crash after original published, before commit; disk-ahead-of-DB chunks | `security.test.ts › recovers when the process dies…` | ✅ |
| Low space → 507, existing tracks still play | `protocol.test.ts` | ✅ |
| Range: 200/206/416/HEAD, multi-range ignored, If-Range, aborted request | `security.test.ts › delivery`; `shared.test.ts` (8 pack examples) | ✅ |
| Rename/redate/type with stale-edit 409 | `library.test.ts`, `library.spec.ts` | ✅ |
| Notes idempotent by client UUID, chronological, paginated, survive replacement, linked to revision | `library.test.ts` | ✅ |
| Replacement with staged edits publishes together; one unfinished candidate per track | `library.test.ts` | ✅ |
| Phone rename during processing wins; candidate becomes explicit conflict; publish/dismiss | `library.test.ts` | ✅ |
| Broken replacement leaves title/date/comments/current intact | `library.test.ts` | ✅ |
| Killed encoder → lease expiry, no second lease, stale worker cannot publish, 3 attempts → Retry | `library.test.ts` | ✅ |
| Restore earlier version; immutable old URL; original hash | `library.test.ts`, `library.spec.ts` | ✅ |
| Oslo gap refused, overlap asks, civil-day ranges (23 h / 25 h), 24 h display | `shared.test.ts`, `library.spec.ts` | ✅ |
| Sorting (Mix 2 < Mix 10, ties by id, null durations last), OR-within/AND-between filters | `shared.test.ts`, `library.spec.ts` | ✅ |
| Tamil + Norwegian search keys | `shared.test.ts`, `library.spec.ts` | ✅ |
| Studio → phone: upload 3, close desktop, fresh session plays, seeks to 80 %, comments, downloads identical bytes | `01-morning.spec.ts` | ✅ (Chromium) |
| Menu order Comments / Download / Edit file; never starts playback; focus returns | `01-morning.spec.ts`, `library.spec.ts` | ✅ |
| Enter = newline, Ctrl/Cmd+Enter = send; failed note keeps text | `01-morning.spec.ts`; code path in `CommentsSheet.tsx` | ✅ / failure path **manual** |
| New version never jumps into old play; explicit switch from 0; old title kept for old stream | `library.spec.ts` | ✅ |
| Mixed batch independent; duplicate names both kept | `library.spec.ts`, `protocol.test.ts` | ✅ |
| Widths 320/393/430/1440, landscape, 200 % zoom, last row above transport, 44 px targets | `visual.spec.ts` + `docs/screenshots` | ✅ |
| Opaque setting, more-contrast, reduced motion, no WebGL, context loss | `visual.spec.ts` | ✅ |
| 1k/10k rows, no list-wide rerender per playhead tick | `docs/HANDOFF.md` measurements | ✅ measured |
| Backup while live + restore drill into empty root, previews regenerated, bytes compared | `backup.test.ts` | ✅ |
| WebKit automation | Not run: WebKit browser not installed in this environment (`WITH_WEBKIT=1` to enable) | ⏳ pending |
| iPhone Safari: lock screen, Bluetooth, call interruption, Files download, cellular, keyboard over composer | **manual** on real device | ⏳ pending |
| Through real Tailscale Serve: identity, ranges via proxy, denial for another tailnet user | **manual** on the host | ⏳ pending |
