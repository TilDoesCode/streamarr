# SCRUB — TV player controls and fast seeks (2026-12-29)

Status: done, released with 0.24.0. Owner (translated): the focus ring on the scrub bar is ugly, "Now playing" is
superfluous, the subtitle menu cannot be navigated properly; skipping back 10–20 s sometimes makes the player go crazy
and load the whole release again.

## Why the player loaded everything again

1. A rebuffer soon after a skip or a start counted as a repeated stall; three of them switched the quality (new session).
   Not counted any more: within 10 s after a seek or the first picture (`SEEK_REBUFFER_MS`).
2. A rebuffer with a full buffer counted too (measured: 40 s ahead, a busy decoder). Not counted from 8 s ahead
   (`FULL_BUFFER_SECONDS`).
3. AAC with a codec delay in MKV gave segment 0 a negative `tfdt` (-1008). ExoPlayer treats that as fatal, so every retry
   after a switch failed. The segmenter clamps it (remux and transcode).

## Seeks

- Client (ExoPlayer): `RewindStore`, up to 256 MB (1/16 of RAM) of recently loaded bytes outside the Java heap; produced
  segments only as one whole copy. Keyframe tolerance 2.5 s, stale clock readings ignored, repeats become one seek,
  key-up commits a scrub.
- Server: read-ahead grows up to `ArticleMaxReadAheadCount` (12) while the reader waits, 0.5 s fragments, growing segments
  are served while ffmpeg writes them, a skip back ends at stored segments. Tool: `server/tools/seekbench`.

| Remux on the emulator, 30 Mbit/s, busy Mac | before | after |
|---|---|---|
| median of 10 / 20 skips until the clock runs | 4.9 s | 2.8 s |
| slowest | 7.3 s | 5.9 s |

## Controls (Android TV)

- Seek bar: line and handle grow and take the accent colour, a bubble shows target and distance, Back drops the jump.
- Up/Down follow the layout. The subtitle menu had one focus request per row; now only the current one asks.
- Only the first 16 subtitle tracks were delivered; now up to 64. "Original" quality lifts the height limit again.

Screenshots: `docs/client/screenshots/SCRUB/`.

## Verification

- Client jest 3343/3343, web 332/332. Server on Linux (ffmpeg 6.1) 2972/2972 before the last small commits; on this Mac the
  same 13 ffmpeg tests fail as on c7f86cbe, compared by name.
- New segments in real players: ExoPlayer (emulator), AVPlayer (macOS), hls.js (Chrome): start, skips, back to 0; quality
  switches in ExoPlayer and Chrome. AVPlayer logs "No response for media file in 6 s" on a 30 Mbit/s remux, on the old
  server too.

## Open

- Not measured on a real TV box, with a real provider or with hardware encoders.
- A stall at 03:49 in the dev build was not reproduced; cause 2 is the likely trigger.
- "Five quick +10" in direct play fetches again (the reserved header/index share takes 32 MB of the article cache).
