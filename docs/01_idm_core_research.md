# VoltDM Core Engine Research: IDM Architecture & Engineering Specification

**Author:** `res-idm`  
**Target:** `VoltDM` Core Download Engine (`c:\Users\harun\Documents\SecondBrain\projects\siphra`)  
**Audience:** `@arch-lead` & Core Implementation Team

---

## 1. Executive Summary

Internet Download Manager (IDM) achieves dramatically higher throughput and resilience than standard browser downloaders through five interlocking mechanisms:

1. **Dual-Phase URL Probing**: Safely determining exact byte length, byte-range capability, validator tokens (`ETag` / `Last-Modified`), and final resolved filenames across quirky CDNs and pre-signed URLs.
2. **Multi-Connection Parallel Segmentation**: Opening 8–16 simultaneous HTTP/1.1 TCP connections (or tuned streams) to bypass per-socket TCP congestion limits and server-side per-connection bandwidth caps.
3. **In-Flight Dynamic Chunk Splitting (Work Stealing)**: Continuously eliminating tail latency by splitting the largest active segment in half whenever another worker finishes early—keeping all connections saturated until the final kilobytes.
4. **Crash-Safe Persistence & Expired URL Recovery**: Persisting byte-level progress and original request context (`Referer`, `Cookie`, `User-Agent`) so downloads survive crashes, reboots, and expired CDN tokens without losing downloaded bytes.
5. **Backpressure-Based Throttling, Queue Scheduling & Verification**: Enforcing global/per-download token-bucket rate limits via TCP flow control, managing concurrent queues with smart retries, and verifying file integrity post-assembly.

This document specifies the exact protocols, state machines, algorithms, data schemas, and edge-case mitigations VoltDM must implement.

---

## 2. URL Probing & Capability Discovery

Before spawning parallel workers, the engine must probe the target URL to discover server capabilities without wasting single-use tokens or corrupting state.

### 2.1 Why `HEAD` Alone Is Unreliable
Many modern servers and CDNs fail or mislead on `HEAD`:
- Pre-signed URLs (AWS S3, Cloudflare R2, GCS) sign the HTTP method (`GET`); a `HEAD` request often returns `403 Forbidden` or `405 Method Not Allowed`.
- Some origin servers omit `Accept-Ranges` or return `Content-Length: 0` on `HEAD`.
- Dynamic PHP/Node download endpoints only execute range logic on `GET`.

### 2.2 Recommended Probe Sequence (`HEAD` -> `GET Range: bytes=0-0` Fallback, or Direct `GET Range: bytes=0-0`)

The cleanest universal probe strategy is **Direct `GET` with `Range: bytes=0-0`** (with `Accept-Encoding: identity`):
- **Why direct `GET` + `Range: bytes=0-0`?** It works on pre-signed `GET` URLs, triggers real CDN range handling, and if the server *ignores* `Range` and replies `200 OK`, **VoltDM can immediately keep streaming that exact HTTP response** into the single-stream downloader without closing and re-opening a second connection (critical for single-use download tokens!).
- *Alternative*: Try `HEAD` first only if inspecting metadata without starting a body transfer; if `HEAD` returns `403`/`405`/`501` or lacks `Content-Length`/`Accept-Ranges`, fall back to `GET` with `Range: bytes=0-0`.

**Mandatory Probe Request Headers:**
```http
GET <url> HTTP/1.1
Host: <host>
User-Agent: <captured_or_default_ua>
Referer: <captured_referer_if_present>
Range: bytes=0-0
Accept-Encoding: identity
Connection: keep-alive
```
> **CRITICAL (`Accept-Encoding: identity`):** Never send `Accept-Encoding: gzip, br` for binary segmented downloads. Transparent HTTP compression breaks byte-range offsets because `Content-Length` may reflect compressed or uncompressed size inconsistently, causing silent corruption when stitching ranges.

### 2.3 Probe Response Decision Matrix

| HTTP Status | Key Headers | Interpretation | VoltDM Action |
| :--- | :--- | :--- | :--- |
| **`206 Partial Content`** | `Content-Range: bytes 0-0/<total>` | Server supports byte ranges; total size is `<total>`. *(Note: `Content-Length` on `206` is `1`, NOT total size!)* | `supports_ranges = true`, `total_bytes = <total>`. Discard/use the 1 byte (`byte[0]`) and launch parallel segments starting from byte `1` (or `0`). |
| **`206 Partial Content`** | `Content-Range: bytes 0-0/*` | Server supports ranges, total length unknown (`*`). | Treat as `supports_ranges = false` (single-stream fallback) unless `Content-Length` from a prior `HEAD` gave exact total. |
| **`200 OK`** | `Content-Length: <N>` | Server ignored `Range`. | `supports_ranges = false`, `total_bytes = <N>`. **Reuse this open response stream directly** as the single-stream download! |
| **`200 OK`** | No `Content-Length` (`Transfer-Encoding: chunked`) | Server ignored `Range` and size is unknown. | `supports_ranges = false`, `total_bytes = null`. **Reuse this open response stream directly**; rely on clean chunked/TLS EOF. |
| **`416 Range Not Satisfiable`** | `Content-Range: bytes */0` | File is legitimately 0 bytes empty. | Create empty 0-byte file, mark `COMPLETED`. |
| **`416 Range Not Satisfiable`** | Other / no `*/0` | Server rejects `bytes=0-0` quirkily. | Retry once with plain `GET` (no `Range` header); if `200 OK`, run single-stream fallback. |
| **`301/302/303/307/308`** | `Location: <next_url>` | Redirect to CDN / mirror. | Follow up to 10 hops; store both `original_url` and `final_url`. Strip sensitive `Authorization`/`Cookie` headers on cross-origin redirects unless explicitly bound. |
| **`401/403/410`** | — | Expired token, missing `Referer`/`Cookie`, or anti-bot block. | Do not retry blindly; transition to `FAILED` / `EXPIRED_URL` with actionable diagnostics. |

### 2.4 Metadata & Filename Resolution
During the probe, extract and persist:
1. **Filename Priority Order**:
   - `Content-Disposition` `filename*=` (RFC 5987 UTF-8 percent-decoded, e.g., `UTF-8''my%20file.zip`)
   - `Content-Disposition` `filename=` (stripped of quotes and any path traversal `../` or `\` characters)
   - Final resolved `final_url` path segment (before `?query`)
   - Original `url` path segment
   - Fallback: `download_<timestamp>.<ext_from_content_type>`
   - Always sanitize Windows reserved characters (`<>:"/\|?*`) and reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1..9`, `LPT1..9`).
2. **Range Consistency Validators**:
   - Store `ETag` **only if strong** (does NOT start with `W/`). Per RFC 9110 §13.1.5, weak ETags (`W/"abc"`) MUST NOT be used for `If-Range` byte-range continuity.
   - Store `Last-Modified` as secondary `If-Range` fallback if no strong `ETag` exists.

---

## 3. Dynamic File Segmentation & Multi-Connection Parallelism

### 3.1 Initial Segmentation Policy
Opening 16 TCP/TLS sockets for small files hurts performance due to TLS handshake latency (`1–3 RTTs` per socket). VoltDM should scale initial connection count dynamically based on `total_bytes`:

| File Size (`total_bytes`) | Initial Connections (`N`) | Notes |
| :--- | :--- | :--- |
| `< 256 KiB` | `1` | Single connection is faster than multi-socket TLS overhead. |
| `256 KiB – 2 MiB` | `2 – 4` | Only split if `total_bytes / N >= MIN_CHUNK_SIZE`. |
| `2 MiB – 32 MiB` | `4 – 8` | Balanced parallelism. |
| `> 32 MiB` | `8 – 16` (user default: `8`) | Full parallel throughput. |

- **`MIN_CHUNK_SIZE`**: `262,144` bytes (`256 KiB`) or `524,288` bytes (`512 KiB`).
- Initial range partitioning for `N` segments over `[0, total_bytes - 1]`:
  - `chunk_size = floor(total_bytes / N)`
  - Segment `i` (`0 <= i < N - 1`): `[i * chunk_size, (i + 1) * chunk_size - 1]`
  - Last segment `N - 1`: `[(N - 1) * chunk_size, total_bytes - 1]`

### 3.2 HTTP/1.1 vs HTTP/2 Socket Behavior (Important Performance Detail)
- **HTTP/1.1**: Each worker opens an independent TCP+TLS connection. This bypasses per-socket server throttling and multiplies aggregate TCP congestion window (`cwnd`).
- **HTTP/2**: Standard HTTP clients multiplex all 8 requests over **one single TCP connection** via ALPN `h2`. If the server throttles per TCP connection or packet loss triggers TCP head-of-line blocking, 8 multiplexed H2 streams perform no better than 1 stream.
- **Recommendation for VoltDM**: Force HTTP/1.1 (`ALPN = ["http/1.1"]`) or maintain isolated non-shared HTTP client connections per worker when `max_connections > 1` so each worker gets its own dedicated TCP socket.

### 3.3 In-Flight Dynamic Chunk Splitting (Work Stealing)

Static segmentation fails when one connection hits a slow CDN edge or throttled TCP route: 7 workers finish in 10 seconds while worker #8 takes another 60 seconds alone. IDM solves this with **in-flight dynamic chunk splitting**.

```
Before split (Worker 2 finishes early; Worker 7 has 40 MB remaining):
Seg 2: [########## DONE ##########] -> Worker 2 becomes idle
Seg 7: [### cursor (10 MB) | -------------- 40 MB remaining -------------- ]

After Work-Steal Split:
Seg 7 (shrunk): [### cursor | ---- 20 MB ---- ]  (Worker 7 continues)
Seg 9 (new):                        [ -------- 20 MB -------- ]  (Worker 2 steals)
```

#### Exact Algorithm
Let `MIN_SPLIT_SIZE = 512 KiB` (`524,288` bytes) and `MIN_ESTIMATED_REMAINING_SECS = 1.5s`.

When any worker `W_idle` finishes its assigned segment `[start, end]`:
1. Acquire the download job's **`Coordinator` mutex** (lightweight, in-memory only—no disk/network I/O inside lock).
2. Check if any `PENDING` (unstarted) segment exists. If yes, pop and assign it to `W_idle` immediately.
3. Otherwise, scan all `ACTIVE` segments `S_i`:
   - Compute `remaining_i = S_i.end - S_i.cursor + 1`.
   - Pick `S_target = argmax(remaining_i)`.
4. **Split Guard Conditions** (ALL must pass):
   - `S_target` exists and `remaining_target >= 2 * MIN_SPLIT_SIZE` (so both halves are at least `MIN_SPLIT_SIZE`).
   - Optional smart heuristic: `remaining_target / max(S_target.ewma_bps, 1) > MIN_ESTIMATED_REMAINING_SECS` (prevents splitting a segment that is already finishing in `< 1.5s` on a fast gigabit link, where a new TLS request would finish slower than just letting `S_target` complete).
   - Total active/pending splits have not exceeded a sanity cap (e.g., `max_total_segments_cap`, say `128`, or simply bounded by `MIN_SPLIT_SIZE`).
5. **Atomic Boundary Shrink & Split**:
   - Compute midpoint aligned to 4 KiB (`4096` bytes):
     ```text
     raw_mid = S_target.cursor + (remaining_target / 2)
     midpoint = (raw_mid + 4095) & ~4095
     // Ensure both sides still satisfy MIN_SPLIT_SIZE after alignment
     ```
   - `old_end = S_target.end`
   - **Update `S_target.end = midpoint - 1`** (atomically visible to `W_target`).
   - Create `S_new = Segment { start: midpoint, end: old_end, cursor: midpoint, state: ACTIVE }`.
   - Persist split to SQLite (or enqueue in coordinator state dirty-set for next checkpoint).
6. Release `Coordinator` mutex.
7. `W_idle` reuses its **existing keep-alive HTTP connection** (zero new TCP/TLS handshake!) to issue:
   ```http
   GET <final_url> HTTP/1.1
   Range: bytes=<midpoint>-<old_end>
   If-Range: <strong_etag_or_last_modified>
   Accept-Encoding: identity
   ```

#### Solving the In-Flight Read Race Condition
When `Coordinator` shrinks `S_target.end` to `midpoint - 1`, `W_target` may already have bytes in its socket receive buffer belonging to `>= midpoint`.
- **Rule**: `W_target` MUST treat `S_target.end` as dynamic. On each read/flush iteration:
  1. Read chunk `buf[0..k]` from socket.
  2. Read current `end_limit = atomic_load(S_target.end)` (or lock briefly before advancing `cursor`).
  3. Compute `bytes_needed = end_limit - S_target.cursor + 1`.
  4. If `bytes_needed <= 0`: stop reading, do NOT write overflow bytes, mark `S_target` `DONE`, close/discard remaining body on that socket (or drain if tiny `< 32 KB` to preserve keep-alive, otherwise close socket so server stops sending the rest of the old range).
  5. If `k > bytes_needed`: write **only** `buf[0..bytes_needed]` at `S_target.cursor`, advance `cursor += bytes_needed`, mark `DONE`, and close the socket cleanly (no bytes past `midpoint - 1` are ever written!).
- This guarantees **strictly disjoint byte ownership** between `W_target` and `W_idle` with zero file corruption.

#### Stall / Straggler Recovery
Each worker tracks an Exponentially Weighted Moving Average (EWMA) throughput and `last_byte_received_at`.
- If `now - last_byte_received_at > STALL_TIMEOUT` (e.g., `15s`):
  - Worker aborts the stalled socket, closes it, and reconnects from `S.cursor` to `S.end` with exponential backoff (`1s, 2s, 4s...`).
  - Because `cursor` tracks the last flushed offset, zero progress is lost.

### 3.4 Mid-Download `If-Range` & Server Rejection Handling
Every segment `GET` request (after the initial probe) MUST send `If-Range: <etag_or_last_modified>` whenever a strong `ETag` or `Last-Modified` was obtained:
- **`206 Partial Content`**: Verify `Content-Range` starts exactly at `bytes <S.cursor>-...`. Proceed normally.
- **`200 OK` (on a Range request)**: Either the file changed on the server (`If-Range` failed) or the server suddenly downgraded/ignored `Range`.
  - **CRITICAL**: Do NOT write this `200 OK` body into segment offsets! Abort the request immediately.
  - Check `ETag` / `Content-Length`: if the remote file actually changed, transition download to `FAILED` (`REMOTE_FILE_CHANGED`) and offer user a clean restart.
- **`401` / `403` / `410`**: Link/token expired. Pause all workers cleanly, keep all downloaded bytes, and transition to `EXPIRED_URL` (see Section 4.3).

### 3.5 Non-Range Fallback (Single-Stream Safe Mode)
When `supports_ranges == false`:
- Lock `max_connections = 1`.
- Disable work stealing and pause/resume (in UI, show "Non-resumable stream" badge; warn user if they attempt to pause/cancel).
- Write sequentially to `<temp_path>` via a single buffered writer.
- **Completion Check**:
  - If `total_bytes != null`: completion is valid **only if** `bytes_written == total_bytes`. If EOF arrives early (`bytes_written < total_bytes`), mark `FAILED` (`PREMATURE_EOF`) rather than silently saving a truncated/corrupted file!
  - If `total_bytes == null` (chunked encoding): completion is valid only if the HTTP client receives a valid `0\r\n\r\n` chunked terminator (or clean TLS `close_notify` for `Connection: close` HTTP/1.0). A raw TCP `RST` or timeout marks `FAILED`.

---

## 4. Pause / Resume, Crash Recovery & State Persistence

### 4.1 Disk Storage Architecture: Pre-Allocated Random-Access `.part` vs Multi-File Segments

| Dimension | Option A: Per-Segment `.part` Files (`seg_0.part`, `seg_1.part`...) | Option B: Single Random-Access `.voltdm.part` File (**Recommended**) |
| :--- | :--- | :--- |
| **Disk Write Concurrency** | Each worker writes to its own file descriptor. | Each worker writes at explicit offset (`pwrite` / `WriteFile` with `OVERLAPPED` offset). Zero lock contention on OS file cache! |
| **Work-Stealing Impact** | Creates many fragment files; needs segment-to-file mapping. | Trivial: any split just writes to its byte range in the single file. |
| **Post-Download Assembly** | **Major Bottleneck**: Must copy/concatenate all `.part` files into final file (`O(N)` disk I/O + **2x free disk space required** during copy). Slow on 20–100 GB files. | **Zero-Copy Instant Completion**: When all segments finish, the file is *already assembled*! Only flush, verify checksum, and atomic `rename` (`O(1)`). |
| **Free Space Check** | Only allocates as bytes arrive (can run out of disk mid-download). | Reserves/checks full `total_bytes` upfront before starting. |

#### Windows NTFS Optimization for Option B (Crucial!)
On Windows, simply calling `SetFilePointerEx` + `SetEndOfFile` and then writing near the end of a 20 GB file causes NTFS to **synchronously zero-fill** all preceding gigabytes, freezing the app for minutes!
- **Solution on Windows**:
  1. Immediately after opening `<filename>.voltdm.part`, issue `DeviceIoControl(handle, FSCTL_SET_SPARSE)` before calling `SetEndOfFile(total_bytes)`.
  2. With `FSCTL_SET_SPARSE`, Windows reserves the logical file size **instantaneously (`< 1 ms`)** with **zero physical zero-fill** and allocates clusters only where workers actually write!
  3. **Write Buffering**: Each worker buffers incoming socket bytes in a `256 KiB – 1 MiB` RAM buffer before issuing an aligned `pwrite` / `WriteFileAtOffset`. This prevents tiny `4 KB` random writes from fragmenting HDDs/SSDs.
  4. On completion, optionally clear sparse flag (`FSCTL_SET_SPARSE` with `SetSparse = FALSE` only if no holes remain, though after full download every byte is written anyway) and atomically rename `<filename>.voltdm.part` -> `<filename>`.

*(Fallback note: If `total_bytes == null`, write sequentially without `SetEndOfFile` since size is unknown.)*

### 4.2 State Persistence Schema (SQLite WAL)

Never rewrite a monolithic JSON state file every 500 ms—it causes high write amplification and risks total state corruption on sudden power loss. Use **SQLite** with:
```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL; -- Safe against app crash; near-zero latency
PRAGMA busy_timeout = 5000;
```

#### Core Tables

**`downloads`**
| Column | Type | Description |
| :--- | :--- | :--- |
| `id` | `TEXT PRIMARY KEY` | UUIDv7 / ULID |
| `original_url` | `TEXT NOT NULL` | Initial captured URL |
| `final_url` | `TEXT` | Resolved post-redirect URL |
| `page_url` | `TEXT` | Browser page URL (`Referer`) for URL refresh |
| `request_headers_json` | `TEXT` | JSON map (`User-Agent`, `Referer`, `Origin`, `Cookie`, custom auth headers) |
| `save_dir` | `TEXT NOT NULL` | Target directory |
| `filename` | `TEXT NOT NULL` | Sanitized target filename |
| `temp_file_path` | `TEXT NOT NULL` | Path to `.voltdm.part` |
| `total_bytes` | `INTEGER` | Nullable (`NULL` if unknown chunked stream) |
| `supports_ranges` | `INTEGER NOT NULL` | `0` or `1` |
| `etag` | `TEXT` | Strong ETag only |
| `last_modified` | `TEXT` | HTTP `Last-Modified` header |
| `status` | `TEXT NOT NULL` | `QUEUED`, `PROBING`, `DOWNLOADING`, `PAUSED`, `EXPIRED_URL`, `VERIFYING`, `COMPLETED`, `FAILED` |
| `queue_id` | `TEXT NOT NULL` | Queue identifier (e.g., `default`, `night`) |
| `priority` | `INTEGER NOT NULL DEFAULT 0` | Higher = scheduled earlier |
| `max_connections` | `INTEGER NOT NULL DEFAULT 8` | Per-download worker cap |
| `speed_limit_bps` | `INTEGER` | `NULL` or `0` = unlimited |
| `expected_hash_algo` | `TEXT` | `sha256`, `md5`, `sha512`, `crc32`, or `NULL` |
| `expected_hash_value` | `TEXT` | Expected hex digest |
| `actual_hash_value` | `TEXT` | Computed digest after completion |
| `error_code` | `TEXT` | Machine-readable error (`EXPIRED_URL`, `DISK_FULL`, etc.) |
| `error_message` | `TEXT` | Human-readable details |
| `created_at` | `INTEGER NOT NULL` | Unix ms |
| `updated_at` | `INTEGER NOT NULL` | Unix ms |
| `completed_at` | `INTEGER` | Unix ms |

**`segments`**
| Column | Type | Description |
| :--- | :--- | :--- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | Segment ID |
| `download_id` | `TEXT NOT NULL REFERENCES downloads(id) ON DELETE CASCADE` | Parent download |
| `start_byte` | `INTEGER NOT NULL` | Inclusive start offset |
| `end_byte` | `INTEGER NOT NULL` | Inclusive end offset |
| `cursor_byte` | `INTEGER NOT NULL` | Next byte offset to download (`start_byte <= cursor_byte <= end_byte + 1`) |
| `state` | `TEXT NOT NULL` | `PENDING`, `ACTIVE`, `DONE` |

#### Crash Recovery Protocol (Zero-Loss & Zero-Gap Guarantee)
1. **Flush-Before-Checkpoint Invariant**:
   - Workers flush their RAM write buffers to the OS file handle (`FlushFileBuffers` on pause/stop; normal buffered `write_at` during active transfer).
   - A lightweight checkpoint loop runs every `1000 ms`: it collects each worker's `flushed_cursor` (bytes already written to the OS file) and commits all updated `segments` rows in **one single SQLite transaction**.
2. **Recovery After Unclean Crash / Power Loss**:
   - On startup, any download found in `DOWNLOADING` or `PROBING` state is transitioned to `PAUSED` (or auto-resumed if `auto_resume_on_startup` is enabled).
   - All `ACTIVE` segments are reset to `PENDING`.
   - **Safety Rewind Optimization**: Because `synchronous = NORMAL` + OS page cache may lag behind a hard power-off by a few hundred milliseconds, on unclean recovery (marked by a `dirty_shutdown` lock/flag cleared only on clean exit), rewind each unfinished segment's `cursor_byte` by `max(start_byte, cursor_byte - 65536)` (64 KiB overlap). Since HTTP Range writes are idempotent, re-downloading 64 KiB per segment completely eliminates silent hole corruption without ever paying `fsync` cost per second!

### 4.3 Expired Download URL Refresh (IDM Signature Feature)
Pre-signed URLs (SharePoint, Google Drive, S3, media CDNs) frequently expire after 15–120 minutes.

**Preservation at Capture Time:**
The browser extension and core engine must save:
- `original_url`, `page_url` (tab URL), `Referer`, `Origin`, `User-Agent`, and relevant `Cookie` header snapshot.

**Refresh Lifecycle:**
1. **Detection**: Any worker receiving `401 Unauthorized`, `403 Forbidden`, `410 Gone`, or a redirect to a login/expired-token HTML page (`Content-Type: text/html` when original `Content-Type` was binary/video):
   - Gracefully pause all sibling workers, flush buffers, commit exact `cursor_byte` offsets to SQLite, and set `status = 'EXPIRED_URL'`.
2. **URL Replacement Flow**:
   - **Via Browser Extension**: User clicks **"Refresh Download Address"** in VoltDM -> VoltDM opens `page_url` in the browser and enters "Refresh Listen Mode" for `download.id`. When the extension intercepts the new download click/stream from that tab, it sends `{ refresh_for_download_id, new_url, new_headers }` over the local bridge.
   - **Manual Paste**: User pastes a fresh URL into the Refresh dialog.
3. **Identity Verification Before Resuming**:
   - Probe the new URL (`GET Range: bytes=0-0`).
   - Verify `supports_ranges == true` AND `new_total_bytes == saved.total_bytes` (and if strong `ETag` exists on both, confirm match; if `ETag` differs because the CDN generates per-token ETags, warn only if `total_bytes` differs!).
   - If `new_total_bytes != saved.total_bytes`: warn user ("File size changed from X to Y — cannot safely resume; start as new download?").
   - If matched: update `original_url`, `final_url`, `request_headers_json` in SQLite, reset status to `DOWNLOADING`, and resume all remaining segments from their exact `cursor_byte` offsets!

---

## 5. Speed Limiter, Checksum Verification & Queue Scheduler

### 5.1 Hierarchical Token-Bucket Speed Limiter
A download with 16 concurrent TCP sockets needs a **shared rate limiter** across all 16 workers, optionally nested under a **global application speed limit**.

#### Algorithm: Async Token Bucket with TCP Backpressure
- **Per-Download Bucket** (`rate_bps = download.speed_limit_bps`):
  - `capacity = clamp(rate_bps * 0.25, 32 KiB, 2 MiB)` (burst headroom prevents micro-stuttering).
  - `tokens` initialized to `capacity`, refilled continuously via `elapsed_secs * rate_bps`.
- **Global Bucket** (`rate_bps = global.speed_limit_bps`):
  - Shared across all active downloads.
- **Worker Acquisition Loop**:
  1. Worker wants to read `chunk_size` (e.g., `16 KiB` when throttled, `64 KiB` when unthrottled—smaller read chunks yield smoother pacing under low limits like `100 KB/s`).
  2. Acquire `chunk_size` tokens from `download_bucket` (if enabled), then from `global_bucket` (if enabled).
  3. If `tokens < requested`: calculate wait duration `wait_ms = ceil((requested - tokens) / rate_bps * 1000)`, clamped to `max 50 ms` per sleep iteration.
     - *Why cap sleep at 50 ms?* If the user drags the speed limiter slider up from `100 KB/s` to `Unlimited` mid-download, workers react within `<= 50 ms` instead of staying stuck in a long sleep!
  4. Only *after* acquiring tokens does the worker call `socket.read()` into its buffer.
- **Why this works cleanly**: Pausing `socket.read()` shrinks the OS TCP receive window (`RCVBUF` fills -> TCP flow control sends smaller `WIN` / `ZeroWindow` to the server). The remote server naturally stops sending packets rather than VoltDM wasting bandwidth and dropping data.

### 5.2 Checksum Verification (SHA-256, SHA-512, MD5, CRC32)
Because parallel segments write bytes **out of sequential order** (e.g., offset 500 MB arrives before offset 10 MB), standard cryptographic hashes like SHA-256/MD5 cannot be computed linearly across parallel workers during transfer.

**VoltDM Verification Strategy:**
1. **Single-Stream Downloads (`max_connections == 1`)**:
   - Hash incrementally in-flight as each sequential buffer is written (`O(1)` extra disk reads).
2. **Multi-Segment Downloads (`max_connections > 1`)**:
   - Once all segments enter `DONE` and file handles are flushed:
     - Transition status to `VERIFYING` (only if `expected_hash_value` is set, OR if user/auto-hash is enabled for completed files).
     - Run a background sequential reader on `.voltdm.part` using `2 MiB – 4 MiB` buffered reads, streaming into SHA-256 / MD5 / SHA-512 / CRC32 (`~1–3 GB/s` on modern CPUs/NVMe).
     - Report progress (`verifying_percent`) to UI without blocking other queued downloads.
     - Compare lowercase hex digest against `expected_hash_value` (or server-supplied `Content-MD5` / `Repr-Digest` / `Digest` header if present).
     - On mismatch: mark `FAILED` (`CHECKSUM_MISMATCH`), keep `.voltdm.part` intact for inspection/retry rather than renaming to a trusted final filename!
   - *Note*: Always provide a one-click **"Compute Checksum (MD5/SHA-256)"** tool in file properties even when no expected hash was supplied upfront.

### 5.3 Queue Scheduler & Concurrency Control
1. **Named Queues**:
   - `Main Queue` (immediate downloads, default `max_concurrent = 3` or `4`).
   - `Scheduled / Night Queue` (runs only inside configured time windows, e.g., `02:00–07:00`, with optional post-completion actions: `Notify`, `Sleep PC`, `Shutdown PC`, `Run Script`).
2. **Scheduling & Fairness**:
   - Order pending `QUEUED` jobs by `(priority DESC, queue_position ASC, created_at ASC)`.
   - **Per-Host Politeness / Connection Cap**: Optional configurable cap (e.g., max `16` total connections per hostname across all concurrent downloads) so 4 simultaneous downloads from the same domain don't trigger `429 Too Many Requests` / IP bans.
3. **Smart Retry & Backoff Policy**:
   - **Transient Errors** (`ECONNRESET`, `ETIMEDOUT`, `DNS_TEMP_FAIL`, HTTP `429`, `500`, `502`, `503`, `504`):
     - Retry automatically with exponential backoff + jitter: `delay = min(60s, 2^attempt) + random(0..1000ms)`, max 5–10 attempts.
     - If server returns `429` or `503` with `Retry-After: <seconds>`, honor `Retry-After` (capped at a reasonable ceiling like 5 minutes, or pause queue item with countdown).
   - **Permanent / Actionable Errors** (`404 Not Found`, `401/403/410` -> `EXPIRED_URL`, `ENOSPC` Disk Full):
     - Do not burn retries. Transition immediately to `FAILED` / `EXPIRED_URL` and surface clear user action.

---

## 6. Critical Edge Cases & Pitfalls Checklist for `@arch-lead`

| Pitfall / Edge Case | What Goes Wrong in Naive Implementations | Required VoltDM Mitigation |
| :--- | :--- | :--- |
| **`206` `Content-Length` Trap** | Reading `Content-Length` (`1`) instead of `Content-Range` total (`104857600`) on `Range: bytes=0-0` probe. | Always parse total size from `Content-Range: bytes <start>-<end>/<total>` on `206` responses. |
| **Transparent `gzip` Compression** | Server compresses stream; byte offsets in `Range` don't match decompressed bytes written to disk -> silent file corruption. | Force `Accept-Encoding: identity` on all probe and segment requests. |
| **Weak `ETag` in `If-Range`** | Server returns `W/"123"` and rejects/ignores `If-Range`, returning `200 OK` full file to every segment worker. | Never send `W/"..."` in `If-Range`; use `Last-Modified` or omit `If-Range` and manually compare response `ETag` on `206`. |
| **`200 OK` on Mid-Download Segment** | Worker expects `206` for `bytes=5000000-9999999`, gets `200 OK` (full file from byte 0) and writes byte 0 at offset 5MB! | Strict status assertion: segment requests for `start > 0` MUST receive `206` with matching `Content-Range` start byte; abort immediately on `200`. |
| **NTFS Synchronous Zero-Fill Freeze** | Calling `SetEndOfFile(20 GB)` without sparse flag freezes UI/disk for minutes on Windows. | Call `DeviceIoControl(..., FSCTL_SET_SPARSE)` before `SetEndOfFile`, or use sparse pre-allocation. |
| **Work-Stealing Overflow Write** | Old worker writes buffered bytes past shrunk `end_byte`, racing with stealing worker. | Re-read atomic `S.end` immediately before cursor commit and clip writes to `end_byte`; close socket if truncated. |
| **Silent Truncation on `chunked` EOF** | TCP `RST` mid-stream looks like end-of-file if `total_bytes == null`. | Verify explicit HTTP chunked `0\r\n\r\n` terminator / TLS `close_notify`; fail cleanly on abrupt socket close. |
| **Filename Collisions & Path Traversal** | `Content-Disposition: ../../evil.exe` or Windows reserved `NUL.txt` crashes or overwrites files. | Strip directory components (`basename`), sanitize reserved chars/names, auto-deduplicate (`file (1).zip`, `file (2).zip`). |
| **Captive Portal / HTML Error Interception** | Wi-Fi login page or Cloudflare challenge returns `200 OK` (`text/html`) mid-download. | Detect `Content-Type: text/html` mismatch when resuming non-HTML binary files; abort segment and surface error. |

---

## 7. Summary Blueprint for Engine Architecture

```text
[Probe Engine] (GET Range: bytes=0-0 + Accept-Encoding: identity)
       │
       ├── supports_ranges == false ──► [Single-Stream Worker] (reuse open 200 stream)
       │
       └── supports_ranges == true  ──► [Sparse/Pre-allocated .voltdm.part]
                                               │
                                    [Segment Coordinator]
                                     ├─ Spawns 1–16 Workers (dedicated HTTP/1.1 sockets)
                                     ├─ Dynamic Work-Stealing (split largest >= 1 MiB)
                                     ├─ Shared TokenBucket (per-download + global)
                                     └─ 1s SQLite WAL Checkpoints (64 KiB crash rewind)
                                               │
                                      All segments DONE
                                               │
                                    [Post-Download Verifier]
                                     ├─ Flush handles -> Sequential Hash (SHA-256/MD5)
                                     └─ Atomic rename (.voltdm.part -> final filename)
```
