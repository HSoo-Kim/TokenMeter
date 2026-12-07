# TokenMeter Handle-Leak Soak Harness (Windows)

Repeatable soak measurement harness that runs the real `main.js` under Electron on Windows with accelerated timers, a separate-process HTTP mock server, and a compiled fake `agy.exe`, measuring Windows kernel handle counts (total and by type), GDI/USER object counts, and Node active resources across phases.

No real internet requests are sent (unexpected non-localhost `fetch`/`net.fetch` calls immediately abort the run), and the real `agy` CLI is never invoked. An isolated temporary `userData` directory and an alternate hotkey (`Ctrl+Alt+Shift+F10`) keep the soak run separate from any live `TokenMeter.exe` instance. The panel window is never shown or focused (opacity 0, `show`/`focus` stubbed), so the run does not flash on screen; `toggle()` still does its main-process work.

A packaged TokenMeter with "start at login" on has a HKCU `Run` entry for its own exe, and Electron's Windows `app.getLoginItemSettings()` only opens `StartupApproved\Run` (and, in Electron 44, leaks that registry handle) when an entry matches. `electron.exe` has no entry, so the harness redirects the lookup to `SOAK_LOGIN_ITEM_EXE` (read-only) and turns `setLoginItemSettings` into a no-op.

## Files

- `soak.cjs` — Electron entry point; compiles `fake-agy.cs`, launches `mock-server.cjs`, seeds temporary `userData`/credentials, patches `globalThis.fetch`, requires `<TM_APP_DIR>/main.js`, drives phases, takes pre/post-GC snapshots, prints per-phase JSON lines + summary table, and writes the full JSON report.
- `mock-server.cjs` — Separate Node process (`ELECTRON_RUN_AS_NODE=1`) serving deterministic repeating status mixes (`200`, `429` with `Retry-After: 1`, `500`, `401`) and OAuth token refresh endpoints for Codex (`chatgpt.com`, `auth.openai.com`) and Claude (`api.anthropic.com`, `console.anthropic.com`), plus `GET /__stats`.
- `fake-agy.cs` — Minimal C# console binary compiled at start via `.NET Framework 4.x` `csc.exe` into a temp folder as `agy.exe` (prepended to `PATH`), returning valid `agy usage --json` output and recording each invocation to `FAKE_AGY_COUNTER`.

## How to Run

Default soak (8 phases × 30s):

```powershell
node_modules\.bin\electron --js-flags=--expose-gc scripts\handle-soak\soak.cjs
```

Or via npm script:

```powershell
npm run test:handles
```

Quick smoke run (2 phases × 10s in PowerShell):

```powershell
$env:SOAK_PHASES='2'; $env:SOAK_PHASE_SECONDS='10'
node_modules\.bin\electron --js-flags=--expose-gc scripts\handle-soak\soak.cjs
```

Compare another checkout (e.g., a fixed branch) using the same harness:

```powershell
$env:TM_APP_DIR='C:\path\to\TokenMeter-fixed'
$env:SOAK_OUT='C:\temp\soak-fixed.json'
node_modules\.bin\electron --js-flags=--expose-gc scripts\handle-soak\soak.cjs
```

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `SOAK_PHASES` | `8` | Number of measurement phases after the baseline (`phase: 0`). |
| `SOAK_PHASE_SECONDS` | `30` | Duration of each active phase in seconds (excludes the ~2.5s snapshot settle/GC window). |
| `SOAK_POLL_SECONDS` | `0.25` | `pollSeconds` written to temp `config.json` for `main.js`'s `setInterval`. |
| `SOAK_TOGGLE_MS` | `1500` | Interval in ms between panel open (`second-instance`) → hide (~300ms later) cycles. Every 5th toggle also calls `window.api.refresh()`. |
| `TM_APP_DIR` | repo root | Directory containing the `main.js` to test. |
| `HANDLE_EXE` | `handle64.exe` (from `PATH`) | Path to Sysinternals `handle64.exe` ([download](https://learn.microsoft.com/sysinternals/downloads/handle)). |
| `SOAK_LOGIN_ITEM_EXE` | `%LOCALAPPDATA%\Programs\TokenMeter\TokenMeter.exe` | Exe whose HKCU `Run` entry the login-item lookup uses; the redirect is skipped when the file is missing. |
| `CSC_EXE` | `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe` | Path to `.NET` C# compiler used to build `agy.exe`. |
| `SOAK_OUT` | `%TEMP%\tokenmeter-handle-soak-<timestamp>.json` | Destination path for the full JSON report. |
| `FAKE_AGY_MODE` | `ok` | Behavior of fake `agy.exe`: `ok`, `fail` (exit 1 with error JSON), or `slow` / `slow:<ms>` (sleep before printing JSON). |
| `FAKE_AGY_SLOW_MS` | `1500` | Delay in ms when `FAKE_AGY_MODE=slow` without a `:<ms>` suffix. |

## Reading the Output

1. **Per-phase JSON lines** (printed to stdout after baseline `phase: 0` and each phase `1..SOAK_PHASES`):
   - `handlesA` / `handlesB`: Total Windows kernel handles in the Electron main process before (`A`, after ~1.5s settle) and after (`B`, after `2× global.gc()` + ~1s wait).
   - `deltaTotalB`: `handlesB - baseline.handlesB`. Sustained monotonic growth across phases indicates a real handle leak rather than GC-reclaimable garbage.
   - `typeDeltaB`: Only handle types whose post-GC count changed vs baseline (e.g., `Event`, `Thread`, `File`, `Section`, `Process`, `WaitCompletionPacket`).
   - `guiA` / `guiB`: `GetGuiResources` counts (`gdi`, `user`) — watch for steady growth if tray icons or menus leak GDI/USER objects.
   - `nodeResourcesA` / `nodeResourcesB`: `process.getActiveResourcesInfo()` counts by libuv/Node resource type — distinguishes JS/libuv leaks from native Electron/Chromium handle leaks.
   - `pollTotal` / `pollStats` / `fakeAgyRuns`: Cumulative work completed so leak rates can be normalized per poll or per `agy` spawn.
2. **Summary table & JSON file (`SOAK_OUT`)**:
   - At completion, a compact table summarizes all phases and prints the overall `deltaB` and `handles/min` rate alongside the path to `SOAK_OUT`.
   - `SOAK_OUT` contains full per-type handle breakdowns for both `A` and `B` snapshots of every phase, suitable for before/after diffing.

## Notes & Known Limitations

- **Non-elevated `handle64.exe`**: Without Administrator privileges, Sysinternals `handle64.exe -s` intermittently fails to resolve some Windows kernel handle type names and prints multiple `<Unknown type>` lines (the total handle count stays accurate). The harness sums duplicate `<Unknown type>` lines and retries up to 3 times per snapshot; if unresolved lines remain, `unresolvedTypeLinesB` is recorded in that phase's JSON. Running from an elevated shell avoids this completely.
- **Background polling during settle window**: Because `main.js` is not modified, its `setInterval` poller continues firing during the 1.5s/1.0s settle waits, so `handlesA`/`handlesB` and `guiA`/`guiB` can include small transient jitter from an in-flight poll.
- **No TLS/HTTP2**: Mock HTTP traffic uses plaintext `http://127.0.0.1`, which exercises Node's real `undici` pool/sockets but does not exercise TLS session/certificate handles.
- **Single-process focus**: `handle64.exe` and `GetGuiResources` measure the Electron main process (`process.pid`), not renderer/utility child processes.

