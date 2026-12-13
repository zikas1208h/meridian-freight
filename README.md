# MERIDIAN FREIGHT — Real-Time Freight Spot-Pricing Engine & Spatial Dispatch Control Tower

A **zero-dependency**, single-threaded **Price-Time Priority Matching Engine** & **Spatial Fleet Dispatch Control Tower** built in **Node.js 24 Native TypeScript** — matching shipper load bids with carrier truck capacity in real time across strategic MENA freight corridors (`CAI → ALX`, `RUH → JED`, `DXB → DAM`) with **atomic binary snapshotting, WAL compaction, deterministic SHA-256 crash recovery**, and an **offline-first Web Mercator vector GIS map**.

---

## Measured Benchmarks (Core Engine vs. Full Network Stack)

Both core data-structure performance and full TCP/HTTP/WebSocket/IPC/WAL overhead are benchmarked and reported separately.

### 1. Core Single-Core Engine (`npm run bench` on Node.js v24.18.0 `win32 x64`)
| Workload | Throughput | Latency / Recovery |
| :--- | :--- | :--- |
| **Pure Matching + LMAX-Style Ring Buffer** (`200k` mixed orders, `113,947` trades) | **1,905,386 orders/sec** (`104.97 ms`) | `p50=1.00 µs` • `p95=1.00 µs` • `p99=2.00 µs` • `p99.9=5.00 µs` |
| **Matching + Binary CRC32 WAL** (`100k` orders, `4.58 MB` log) | **1,102,913 orders/sec** (`90.67 ms`) | Cold WAL Replay: **1,915,412 events/sec** (`52.21 ms`), `SHA-256 Match: true` |
| **Atomic Binary Snapshot + WAL Compaction** (`100k` orders) | `14.57 ms` snapshot write (`356.0 KB` vs `4.58 MB` WAL) | Cold Snapshot Recovery: **9.232 ms**, `SHA-256 Match: true` |

### 2. End-to-End Network Gateway (`npm run bench:e2e`: HTTP + IPC + Disk WAL + 20 Live WebSockets)
| Metric | Measured Result |
| :--- | :--- |
| **Concurrent Load** | `2,000` `POST /api/orders` requests across `25` workers + `20` live WS clients (`2,320` frames) |
| **E2E Throughput** | **658 req/sec** (`3,038.49 ms`, `0` errors) |
| **E2E Latency (ms)** | `p50 = 38.62 ms` • `p95 = 52.80 ms` • `p99 = 59.31 ms` • `max = 74.75 ms` |
| **Snapshot + Delta `SIGKILL` Recovery** | `207.85 ms` round-trip (`snapSeq=2,268`, `delta=50`, `SHA-256 Match: true`) |

### 3. Head-to-Head: Naive Sorted Array vs. Custom RB-Tree + Intrusive DLL (`5,000` ops/depth)
| Resting Book Depth | Custom Engine (ms) | Custom ops/sec | Naive Array (ms) | Naive ops/sec | Speedup |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **1,000 levels** | `0.75 ms` | 6,659,563 | `52.88 ms` | 94,545 | **70.4x** |
| **5,000 levels** | `0.90 ms` | 5,580,980 | `131.36 ms` | 38,064 | **146.6x** |
| **10,000 levels** | `0.47 ms` | 10,624,734 | `226.88 ms` | 22,038 | **482.1x** |

---

## System Architecture

```mermaid
flowchart LR
    UI["Spatial Control Tower UI\n(public/index.html + mapRenderer.js + charts.js + menaMapData.js)"] <-- "REST + RFC 6455 WebSocket (/ws)" --> GW["Gateway Process\n(src/server/gateway.ts)"]
    GW <-- "IPC (Tenders / 25Hz Telemetry / SIGKILL Chaos)" --> EP["Isolated Engine Child Process\n(src/engine/engineProcess.ts)"]

    subgraph CORE["Single-Threaded Deterministic Matching Core"]
        RB["LMAX-Inspired Ring Buffer\n(65,536 pre-allocated slots)\nwriteSeq -> walSeq -> matchSeq -> publishSeq"]
        WAL["48B Binary CRC32 WAL\n+ Atomic Binary Snapshot (.snap)"]
        ME["MatchingEngine\n(Fixed-Point Integer Cents)\nCAI-ALX-40FT | RUH-JED-RFR | DXB-DAM-FLT"]
        OB["Limit Order Book\nRed-Black Tree (O(1) min/max cache)\n+ Intrusive DLL (FIFO) + HashMap (O(1) Cancel/Reduce)"]
        HIST["O(1) Nanosecond Latency Histogram\n+ Canonical SHA-256 Hasher"]

        RB --> WAL
        WAL --> ME
        ME --> OB
        ME --> HIST
    end

    EP --> RB
```

---

## Deterministic Crash-Recovery Sequence (`Snapshot + Delta WAL`)

```mermaid
sequenceDiagram
    participant UI as Spatial Control Tower
    participant GW as Gateway Process
    participant ENG1 as Engine Process #1
    participant DISK as meridian.wal.snap + meridian.wal
    participant ENG2 as Engine Process #2

    UI->>GW: POST /api/wal/snapshot (or auto at 25k records)
    GW->>ENG1: TAKE_SNAPSHOT
    ENG1->>DISK: Write temp .snap + fsync + atomic rename -> truncate WAL
    UI->>GW: POST /api/chaos/kill
    GW->>ENG1: PREPARE_CRASH -> preCrashHash (SHA-256) -> process.kill("SIGKILL")
    GW-->>UI: WS ENGINE_CRASHED

    UI->>GW: POST /api/chaos/recover
    GW->>ENG2: fork(engineProcess.ts)
    ENG2->>DISK: BinarySnapshot.read(.snap) + BinaryWAL.replay(seq > snapshotSeq)
    ENG2-->>GW: ENGINE_READY (postCrashHash, usedSnapshot=true)
    GW-->>UI: WS ENGINE_RECOVERED (hashMatch === true ✓)
```

---

## Strategic MENA Freight Corridors & Spot-Matching Semantics

| Contract ID | Corridor | Distance | Equipment | Base Spot Rate |
| :--- | :--- | :---: | :--- | :---: |
| **`CAI-ALX-40FT`** | Cairo Logistics Hub → Alexandria Port | `220 km` | 40ft Dry Container | `$420.00 / load` (`$1.91/km`) |
| **`RUH-JED-RFR`** | Riyadh Dry Port → Jeddah Islamic Port | `950 km` | 20T Reefer Cold-Chain | `$1,480.00 / load` (`$1.56/km`) |
| **`DXB-DAM-FLT`** | Jebel Ali Port → King Abdulaziz Port (Dammam) | `860 km` | Heavy Flatbed | `$1,260.00 / load` (`$1.47/km`) |

- **Zero External Runtime Dependencies:** Runs directly on **Node.js 24 Native TypeScript** (`strip` mode) with a hand-crafted **RFC 6455 WebSocket server** (`src/server/wsServer.ts`) and self-contained **Web Mercator Vector GIS Map** (`public/menaMapData.js`).
- **FIFO-Preserving Qty Reduce (`-1T`):** `PATCH /api/orders/:id` reduces resting quantity in-place in `O(1)` without losing queue position.
- **CI & Container Ready:** Includes `.github/workflows/ci.yml` (`npm test`, `npm run bench`, `npm run bench:e2e`) and `Dockerfile` with `HEALTHCHECK`.

---

## Quick Start

Requires **Node.js 24+** (no `npm install` needed), or **Docker**.

```bash
# 1. Start the Spatial Control Tower + Engine
npm start
# Open http://127.0.0.1:3000 in your browser

# 2. Run all 7 unit & invariant tests (RB-Tree 50k fuzz, OrderBook FIFO/FOK/IOC, RingBuffer, WAL + Snapshot replay)
npm test

# 3. Run Core Single-Core Benchmark & End-to-End HTTP/WS Benchmark
npm run bench
npm run bench:e2e

# 4. Or run via Docker
docker build -t meridian-freight .
docker run -p 3000:3000 meridian-freight
```

---

## 60–90 Second Video Demo Script

1. **0:00–0:15 (Spatial Map & Live Corridor Matching):** Open `http://127.0.0.1:3000`. Show the Web Mercator MENA vector map with animated trucks moving across **`CAI → ALX`**, **`RUH → JED`**, and **`DXB → DAM`** (click **`Focus Lane`** to zoom right into Cairo–Alexandria Desert Road), alongside `2 µs` `p99` core match latency.
2. **0:15–0:35 (Algorithmic Proof — Naive vs. Engine Race + 25k Burst):** Click **`⚔ Naive Race`** in the map dock to watch the Red-Black Tree + Intrusive DLL beat a sorted-array order book by **70x–482x**, then click **`🔥 25k Burst`** to flood the Ring Buffer and auto-compact the binary WAL.
3. **0:35–0:55 (Live Tender, `-1T` FIFO Reduce & `O(1)` Cancel):** Click any level on the **L2 Spot Rate Ladder**, post a passive Load Bid, click **`-1T`** (O(1) FIFO-preserving qty reduction), then click **`Cancel`**.
4. **0:55–1:20 (Chaos Proof — Snapshot + `SIGKILL` + WAL Replay):** Click **`Snap`** to write a compact CRC32 binary snapshot, then click **`⚡ Kill & Replay WAL`**. Watch the engine child process die (`SIGKILL`), recover from Snapshot + Delta WAL, and prove **`VERIFIED MATCH ✓`** via SHA-256.
