# Repeatable focused Windows GUI verification for TokenMeter quota refresh & process lifecycle.
# - Uses an isolated temp userData profile and clean Explorer-like child env; never touches user preferences/credentials.
# - Never injects keyboard input, never opens interactive login, never kills unrelated processes by name.
# - Restricts process/window measurements to task-owned PIDs (keyed by PID + CreationTime); no full command lines or unrelated window titles.
param(
  [string]$Worktree = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
)

$ErrorActionPreference = 'Stop'

$electron = Join-Path $Worktree 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path $electron)) {
  throw "Electron binary not found at $electron"
}

$csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) {
  throw "C# compiler not found at $csc"
}

$qaDir = Join-Path ([System.IO.Path]::GetTempPath()) ("tokenmeter-qa-verify-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $qaDir -Force | Out-Null

try {
  # 1. Compile true Subsystem-2 (Windows GUI, zero console) monitor + launcher
  $monCs = Join-Path $qaDir 'GuiTreeMonitor.cs'
  $monExe = Join-Path $qaDir 'GuiTreeMonitor.exe'
  @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

class GuiTreeMonitor {
    private const uint EVENT_OBJECT_CREATE = 0x8000;
    private const uint EVENT_OBJECT_HIDE = 0x8003;
    private const uint EVENT_SYSTEM_FOREGROUND = 0x0003;
    private const uint WINEVENT_OUTOFCONTEXT = 0x0000;

    private delegate void WinEventDelegate(IntPtr h, uint ev, IntPtr hwnd, int obj, int child, uint tid, uint t);
    [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr mod, WinEventDelegate cb, uint pid, uint tid, uint flags);
    [DllImport("user32.dll")] static extern bool UnhookWinEvent(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetMessage(out MSG m, IntPtr h, uint min, uint max);
    [DllImport("user32.dll")] static extern bool PostThreadMessage(uint tid, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
    [DllImport("kernel32.dll")] static extern bool FreeConsole();
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool AttachConsole(uint pid);
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateToolhelp32Snapshot(uint f, uint p);
    [DllImport("kernel32.dll", EntryPoint="Process32FirstW", CharSet=CharSet.Unicode)] static extern bool Process32FirstW(IntPtr s, ref PE32W pe);
    [DllImport("kernel32.dll", EntryPoint="Process32NextW", CharSet=CharSet.Unicode)] static extern bool Process32NextW(IntPtr s, ref PE32W pe);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint acc, bool inh, uint pid);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetProcessTimes(IntPtr h, out long ct, out long et, out long kt, out long ut);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool CreateProcessW(string app, string cmd, IntPtr pa, IntPtr ta, bool inh, uint fl, IntPtr env, string cwd, ref SI si, out PI pi);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
    [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr h, uint code);

    [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr h; public uint m; public IntPtr w, l; public uint t; public int x, y; }
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct SI { public uint cb; public string a,b,c; public uint d,e,f,g,h,i,j,k; public ushort l,m; public IntPtr n,o,p,q; }
    [StructLayout(LayoutKind.Sequential)] struct PI { public IntPtr hp, ht; public uint pid, tid; }
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct PE32W {
        public uint dwSize, cntUsage, th32ProcessID;
        public IntPtr th32DefaultHeapID;
        public uint th32ModuleID, cntThreads, th32ParentProcessID;
        public int pcPriClassBase; public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string szExeFile;
    }

    class ProcRec {
        public uint Pid, Ppid;
        public string Name;
        public long CreationTime, FirstMs, LastMs;
        public bool Alive;
        public int AttOk, AttFail, LastErr;
        public long ConsoleHwnd;
        public string ConsoleClass = "";
        public bool ConsoleVis;
    }

    static long GetCT(uint pid) {
        IntPtr h = OpenProcess(0x1000, false, pid);
        if (h == IntPtr.Zero) return 0;
        long ct, et, kt, ut;
        bool ok = GetProcessTimes(h, out ct, out et, out kt, out ut);
        CloseHandle(h);
        return ok ? ct : 0;
    }

    static string Esc(string s) {
        return (s ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"");
    }

    static void Main(string[] args) {
        string reportPath = args[0];
        string exe = args[1];
        string cmdLine = args[2];
        string cwd = args[3];
        int postWaitMs = args.Length > 4 ? int.Parse(args[4]) : 2000;

        long epochStart = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var sw = Stopwatch.StartNew();
        var tree = new Dictionary<string, ProcRec>();
        var livePidKey = new Dictionary<uint, string>();
        var winEvs = new List<string>();
        object lk = new object();
        bool running = true;
        int baseOC = Process.GetProcessesByName("OpenConsole").Length;
        int baseWT = Process.GetProcessesByName("WindowsTerminal").Length;
        int maxOC = baseOC, maxWT = baseWT;

        Action<bool> scan = (checkConsole) => {
            IntPtr snap = CreateToolhelp32Snapshot(2, 0);
            var cur = new Dictionary<uint, Tuple<uint, string, long>>();
            if (snap != IntPtr.Zero && snap != new IntPtr(-1)) {
                try {
                    var pe = new PE32W { dwSize = (uint)Marshal.SizeOf(typeof(PE32W)) };
                    if (Process32FirstW(snap, ref pe)) {
                        do {
                            cur[pe.th32ProcessID] = Tuple.Create(pe.th32ParentProcessID, pe.szExeFile, GetCT(pe.th32ProcessID));
                        } while (Process32NextW(snap, ref pe));
                    }
                } finally { CloseHandle(snap); }
            }
            long now = sw.ElapsedMilliseconds;
            var toCheck = new List<ProcRec>();
            lock (lk) {
                bool ch = true;
                while (ch) {
                    ch = false;
                    foreach (var kv in cur) {
                        uint pid = kv.Key;
                        uint ppid = kv.Value.Item1;
                        long ct = kv.Value.Item3;
                        if (ct == 0) continue;
                        string key = pid + ":" + ct;
                        if (tree.ContainsKey(key)) continue;
                        string pkey;
                        if (livePidKey.TryGetValue(ppid, out pkey)) {
                            var pr = tree[pkey];
                            if (ct >= pr.CreationTime && (pr.Alive || (now - pr.LastMs) < 200)) {
                                var nr = new ProcRec { Pid = pid, Ppid = ppid, Name = kv.Value.Item2, CreationTime = ct, FirstMs = now, LastMs = now, Alive = true };
                                tree[key] = nr;
                                livePidKey[pid] = key;
                                ch = true;
                            }
                        }
                    }
                }
                foreach (var kv in tree) {
                    var r = kv.Value;
                    Tuple<uint, string, long> ci;
                    if (cur.TryGetValue(r.Pid, out ci) && ci.Item3 == r.CreationTime) {
                        r.LastMs = now; r.Alive = true;
                        if (checkConsole && !r.Name.Equals("electron.exe", StringComparison.OrdinalIgnoreCase) && !r.Name.Equals("conhost.exe", StringComparison.OrdinalIgnoreCase)) {
                            toCheck.Add(r);
                        }
                    } else {
                        r.Alive = false;
                    }
                }
            }
            if (checkConsole) {
                foreach (var r in toCheck) {
                    FreeConsole();
                    if (AttachConsole(r.Pid)) {
                        r.AttOk++;
                        IntPtr cw = GetConsoleWindow();
                        if (cw != IntPtr.Zero) {
                            r.ConsoleHwnd = cw.ToInt64();
                            var sb = new StringBuilder(128); GetClassName(cw, sb, sb.Capacity);
                            r.ConsoleClass = sb.ToString();
                            if (IsWindowVisible(cw)) r.ConsoleVis = true;
                        }
                        FreeConsole();
                    } else {
                        r.AttFail++;
                        r.LastErr = Marshal.GetLastWin32Error();
                    }
                }
                int oc = Process.GetProcessesByName("OpenConsole").Length;
                int wt = Process.GetProcessesByName("WindowsTerminal").Length;
                if (oc > maxOC) maxOC = oc;
                if (wt > maxWT) maxWT = wt;
            }
        };

        uint msgTid = 0;
        var ready = new ManualResetEventSlim(false);
        WinEventDelegate cb = (h, ev, hwnd, obj, child, tid, time) => {
            if (hwnd == IntPtr.Zero) return;
            if (ev != EVENT_SYSTEM_FOREGROUND && (obj != 0 || child != 0)) return;
            uint pid; GetWindowThreadProcessId(hwnd, out pid);
            if (pid == 0) return;
            scan(false);
            string pname = null;
            lock (lk) {
                string k;
                if (livePidKey.TryGetValue(pid, out k)) pname = tree[k].Name;
            }
            if (pname == null) return;
            var sb = new StringBuilder(128); GetClassName(hwnd, sb, sb.Capacity);
            bool vis = IsWindowVisible(hwnd);
            if (vis || !pname.Equals("electron.exe", StringComparison.OrdinalIgnoreCase) || sb.ToString().IndexOf("Console", StringComparison.OrdinalIgnoreCase) >= 0) {
                lock (lk) {
                    winEvs.Add(string.Format("{{\"ms\":{0},\"ev\":{1},\"pid\":{2},\"proc\":\"{3}\",\"cls\":\"{4}\",\"vis\":{5}}}",
                        sw.ElapsedMilliseconds, ev, pid, Esc(pname), Esc(sb.ToString()), vis ? "true" : "false"));
                }
            }
        };
        new Thread(() => {
            msgTid = GetCurrentThreadId();
            IntPtr h1 = SetWinEventHook(EVENT_OBJECT_CREATE, EVENT_OBJECT_HIDE, IntPtr.Zero, cb, 0, 0, WINEVENT_OUTOFCONTEXT);
            IntPtr h2 = SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, IntPtr.Zero, cb, 0, 0, WINEVENT_OUTOFCONTEXT);
            ready.Set();
            MSG m; while (GetMessage(out m, IntPtr.Zero, 0, 0)) {}
            if (h1 != IntPtr.Zero) UnhookWinEvent(h1);
            if (h2 != IntPtr.Zero) UnhookWinEvent(h2);
        }) { IsBackground = true }.Start();
        ready.Wait();

        var si = new SI { cb = (uint)Marshal.SizeOf(typeof(SI)) };
        PI pi;
        if (!CreateProcessW(exe, cmdLine, IntPtr.Zero, IntPtr.Zero, false, 0, IntPtr.Zero, cwd, ref si, out pi)) {
            File.WriteAllText(reportPath, "{\"error\":\"CreateProcessW failed: " + Marshal.GetLastWin32Error() + "\"}");
            return;
        }
        long rootCt = GetCT(pi.pid);
        string rootKey = pi.pid + ":" + rootCt;
        lock (lk) {
            tree[rootKey] = new ProcRec { Pid = pi.pid, Ppid = (uint)Process.GetCurrentProcess().Id, Name = Path.GetFileName(exe), CreationTime = rootCt, FirstMs = sw.ElapsedMilliseconds, LastMs = sw.ElapsedMilliseconds, Alive = true };
            livePidKey[pi.pid] = rootKey;
        }

        var poller = new Thread(() => { while (running) { scan(true); Thread.Sleep(20); } }) { IsBackground = true };
        poller.Start();

        uint waitRes = WaitForSingleObject(pi.hp, 35000);
        uint exitCode = 999;
        if (waitRes != 0) TerminateProcess(pi.hp, 1);
        else GetExitCodeProcess(pi.hp, out exitCode);
        CloseHandle(pi.ht); CloseHandle(pi.hp);
        Thread.Sleep(postWaitMs);
        running = false;
        poller.Join(1000);
        if (msgTid != 0) PostThreadMessage(msgTid, 0x0012, IntPtr.Zero, IntPtr.Zero);

        var list = new List<ProcRec>(tree.Values);
        list.Sort((a, b) => a.FirstMs.CompareTo(b.FirstMs));
        var procJson = new List<string>();
        foreach (var p in list) {
            procJson.Add(string.Format("{{\"pid\":{0},\"ppid\":{1},\"name\":\"{2}\",\"firstMs\":{3},\"lastMs\":{4},\"alive\":{5},\"attOk\":{6},\"attFail\":{7},\"lastErr\":{8},\"cw\":{9},\"cwClass\":\"{10}\",\"cwVis\":{11}}}",
                p.Pid, p.Ppid, Esc(p.Name), p.FirstMs, p.LastMs, p.Alive ? "true" : "false", p.AttOk, p.AttFail, p.LastErr, p.ConsoleHwnd, Esc(p.ConsoleClass), p.ConsoleVis ? "true" : "false"));
        }

        int endOC = Process.GetProcessesByName("OpenConsole").Length;
        int endWT = Process.GetProcessesByName("WindowsTerminal").Length;
        string json = string.Format(
            "{{\"epochStart\":{0},\"ownCW\":{1},\"rootPid\":{2},\"waitRes\":{3},\"exitCode\":{4},\"baseOC\":{5},\"peakOC\":{6},\"endOC\":{7},\"baseWT\":{8},\"peakWT\":{9},\"endWT\":{10},\"procs\":[{11}],\"winEvents\":[{12}]}}",
            epochStart, GetConsoleWindow().ToInt64(), pi.pid, waitRes, exitCode,
            baseOC, maxOC, endOC, baseWT, maxWT, endWT,
            string.Join(",", procJson), string.Join(",", winEvs));
        File.WriteAllText(reportPath, json);
    }
}
'@ | Set-Content -Path $monCs -Encoding utf8
  & $csc /nologo /target:winexe /out:$monExe $monCs

  # 2. Compile deterministic native CUI (Subsystem-3) fixture simulating agy.exe behaviors
  $fixCs = Join-Path $qaDir 'QuotaCliFixture.cs'
  $fixExe = Join-Path $qaDir 'QuotaCliFixture.exe'
  @'
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

class QuotaCliFixture {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct SI { public uint cb; public string a,b,c; public uint d,e,f,g,h,i,j,k; public ushort l,m; public IntPtr n,o,p,q; }
    [StructLayout(LayoutKind.Sequential)] struct PI { public IntPtr hp, ht; public uint pid, tid; }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool CreateProcessW(string app, string cmd, IntPtr pa, IntPtr ta, bool inh, uint fl, IntPtr env, string cwd, ref SI si, out PI pi);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

    static uint SpawnSelf(string arg, uint flags) {
        string self = Process.GetCurrentProcess().MainModule.FileName;
        var si = new SI { cb = (uint)Marshal.SizeOf(typeof(SI)) };
        PI pi;
        if (!CreateProcessW(self, "\"" + self + "\" " + arg, IntPtr.Zero, IntPtr.Zero, false, flags, IntPtr.Zero, null, ref si, out pi))
            throw new Exception("CreateProcessW failed: " + Marshal.GetLastWin32Error());
        CloseHandle(pi.ht); CloseHandle(pi.hp);
        return pi.pid;
    }

    static int Main(string[] args) {
        if (args.Length > 0 && args[0] == "--mid") {
            uint gc = SpawnSelf("--leaf", 0x08000000); // CREATE_NO_WINDOW
            string pfile = Environment.GetEnvironmentVariable("FIXTURE_GC_FILE");
            if (!string.IsNullOrEmpty(pfile)) File.WriteAllText(pfile, gc.ToString());
            Thread.Sleep(30000);
            return 0;
        }
        if (args.Length > 0 && args[0] == "--leaf") {
            Thread.Sleep(120000);
            return 0;
        }
        string mode = Environment.GetEnvironmentVariable("FIXTURE_MODE") ?? "success";
        if (mode == "success") {
            Console.WriteLine("{\"status\":\"SUCCESS\",\"command\":{\"name\":\"usage\",\"data\":{\"groups\":[{\"name\":\"Gemini Models\",\"buckets\":[{\"id\":\"g-w\",\"name\":\"Weekly Limit Remaining\",\"window\":\"weekly\",\"remaining_fraction\":0.91,\"reset_time\":\"2026-12-08T06:58:10Z\"},{\"id\":\"g-5h\",\"name\":\"Five Hour Limit Remaining\",\"window\":\"5h\",\"remaining_fraction\":0.95,\"reset_time\":\"2026-12-03T15:08:21Z\"}]}]}}}");
            return 0;
        }
        if (mode == "error") {
            Console.Error.WriteLine("Not authenticated. Please sign in.");
            return 1;
        }
        if (mode == "hang-tree") {
            uint mid = SpawnSelf("--mid", 0x00000008); // DETACHED_PROCESS child
            string mfile = Environment.GetEnvironmentVariable("FIXTURE_MID_FILE");
            if (!string.IsNullOrEmpty(mfile)) File.WriteAllText(mfile, mid.ToString());
            Thread.Sleep(30000);
            return 0;
        }
        return 2;
    }
}
'@ | Set-Content -Path $fixCs -Encoding utf8
  & $csc /nologo /target:exe /out:$fixExe $fixCs

  # Helper to run Electron under GuiTreeMonitor with clean Explorer-like env
  function Invoke-GuiMonitor {
    param(
      [string]$Label,
      [string]$ScriptPath,
      [hashtable]$ExtraEnv = @{},
      [int]$PostWaitMs = 2000
    )
    $rep = Join-Path $qaDir ("rep_" + $Label + ".json")
    $log = Join-Path $qaDir ("log_" + $Label + ".jsonl")
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $monExe
    $psi.Arguments = "`"$rep`" `"$electron`" `"`"`"$electron`"`" `"`"$ScriptPath`"`"`" `"$Worktree`" $PostWaitMs"
    $psi.WorkingDirectory = $Worktree
    $psi.UseShellExecute = $false
    foreach ($k in @($psi.EnvironmentVariables.Keys)) {
      if ($k -like 'ANTIGRAVITY_*' -or $k -eq 'TERM' -or $k -eq 'ELECTRON_RUN_AS_NODE') {
        $psi.EnvironmentVariables.Remove($k)
      }
    }
    $psi.EnvironmentVariables['TOKENMETER_WORKTREE'] = $Worktree
    $psi.EnvironmentVariables['TOKENMETER_TRACE_FILE'] = $log
    foreach ($kv in $ExtraEnv.GetEnumerator()) {
      $psi.EnvironmentVariables[$kv.Key] = [string]$kv.Value
    }
    $p = [System.Diagnostics.Process]::Start($psi)
    $p.WaitForExit(45000) | Out-Null
    $report = Get-Content $rep -Raw | ConvertFrom-Json
    $traces = if (Test-Path $log) { @(Get-Content $log | ForEach-Object { $_ | ConvertFrom-Json }) } else { @() }
    return @{ Report = $report; Traces = $traces }
  }

  # 3. Suite A: Deterministic native GUI fixture (success, error, timeout-tree, quit-tree)
  $fixtureHarness = Join-Path $qaDir 'suite_a_fixture.cjs'
  @'
const { app } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const worktree = process.env.TOKENMETER_WORKTREE;
const traceFile = process.env.TOKENMETER_TRACE_FILE;
const mode = process.env.SUITE_MODE;
const fixtureExe = process.env.FIXTURE_EXE;

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'tm-qa-fix-')));
const trace = (event, extra = {}) => fs.appendFileSync(traceFile, JSON.stringify({ ts: Date.now(), event, ...extra }) + '\n');

app.whenReady().then(async () => {
  const ag = require(path.join(worktree, 'antigravity.js'));
  try {
    if (mode === 'success') {
      const res = await ag._test.fetchQuota('en', { find: () => fixtureExe, coalesce: false });
      assert.equal(res.loggedIn, true);
      assert.equal(res.windows.length, 2);
      assert.equal(ag._test.activeChildren.size, 0);
      trace('fixture-success-ok', { windows: res.windows.length });
    } else if (mode === 'error') {
      let msg = '';
      try {
        await ag._test.fetchQuota('en', { find: () => fixtureExe, coalesce: false });
      } catch (e) {
        msg = e.message;
      }
      assert.match(msg, /sign in/i);
      assert.equal(ag._test.activeChildren.size, 0);
      trace('fixture-error-ok', { msg });
    } else if (mode === 'timeout') {
      let code = '';
      try {
        await ag._test.runUsageCli(fixtureExe, { timeoutMs: 800 });
      } catch (e) {
        code = e.code;
      }
      assert.equal(code, 'ETIMEDOUT');
      assert.equal(ag._test.activeChildren.size, 0);
      trace('fixture-timeout-ok', { code });
    } else if (mode === 'quit') {
      const p = ag._test.runUsageCli(fixtureExe, { timeoutMs: 15000 }).catch(e => trace('fixture-quit-rejected', { code: e.code }));
      await new Promise(r => setTimeout(r, 700));
      assert.equal(ag._test.activeChildren.size, 1);
      trace('fixture-quit-trigger');
      ag.cleanup();
      assert.equal(ag._test.activeChildren.size, 0);
      app.quit();
      return;
    }
    app.quit();
  } catch (err) {
    trace('fixture-fail', { message: err?.message || String(err) });
    app.exit(1);
  }
});
'@ | Set-Content -Path $fixtureHarness -Encoding utf8

  # Start an unrelated sibling process to verify cleanup never interferes with other sessions
  $peer = Start-Process -FilePath $fixExe -ArgumentList '--leaf' -PassThru -WindowStyle Hidden
  try {
    Write-Output "=== SUITE A: Deterministic Native CUI Fixture inside Subsystem-2 GUI Electron ==="
    foreach ($m in @('success', 'error', 'timeout', 'quit')) {
      $midFile = Join-Path $qaDir "mid_$m.txt"
      $gcFile = Join-Path $qaDir "gc_$m.txt"
      $fMode = if ($m -eq 'timeout' -or $m -eq 'quit') { 'hang-tree' } else { $m }
      $res = Invoke-GuiMonitor -Label "fixture_$m" -ScriptPath $fixtureHarness -ExtraEnv @{
        SUITE_MODE = $m
        FIXTURE_EXE = $fixExe
        FIXTURE_MODE = $fMode
        FIXTURE_MID_FILE = $midFile
        FIXTURE_GC_FILE = $gcFile
      } -PostWaitMs 1200

      $r = $res.Report
      $aliveAfter = @($r.procs | Where-Object { $_.alive })
      $visibleNonElectron = @($r.winEvents | Where-Object { $_.vis -and $_.proc -ne 'electron.exe' })
      $nonZeroCw = @($r.procs | Where-Object { $_.cw -ne 0 })
      $wtDelta = $r.peakWT - $r.baseWT
      $ocDelta = $r.peakOC - $r.baseOC

      Write-Output ("  [{0,-7}] Exit={1} Procs={2} AliveAfter={3} VisibleNonElectron={4} NonZeroCW={5} WTDelta={6} OCDelta={7} PeerAlive={8}" -f `
        $m, $r.exitCode, $r.procs.Count, $aliveAfter.Count, $visibleNonElectron.Count, $nonZeroCw.Count, $wtDelta, $ocDelta, (-not $peer.HasExited))
      if ($r.exitCode -ne 0) { throw "Fixture $m failed with exitCode=$($r.exitCode)" }
      if ($aliveAfter.Count -ne 0) { throw "Fixture $m left $($aliveAfter.Count) lingering process(es)" }
      if ($visibleNonElectron.Count -ne 0) { throw "Fixture $m showed visible non-Electron window(s)" }
      if ($nonZeroCw.Count -ne 0) { throw "Fixture $m had non-zero console HWND" }
      if ($wtDelta -gt 0 -or $ocDelta -gt 0) { throw "Fixture $m triggered WindowsTerminal/OpenConsole" }
      if ($peer.HasExited) { throw "Fixture $m interfered with unrelated peer process" }
    }

    # 4. Suite B: Real isolated TokenMeter main.js GUI + periodic poll + open meter (real agy usage --json) + quit
    Write-Output "`n=== SUITE B: Real Isolated TokenMeter GUI (Phase 1 Periodic vs Phase 2 Open Meter vs Phase 3 Quit) ==="
    $realHarness = Join-Path $qaDir 'suite_b_real_gui.cjs'
    @'
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const worktree = process.env.TOKENMETER_WORKTREE;
const traceFile = process.env.TOKENMETER_TRACE_FILE;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-qa-real-'));
const trace = (event, extra = {}) => fs.appendFileSync(traceFile, JSON.stringify({ ts: Date.now(), event, ...extra }) + '\n');

app.setPath('userData', dataDir);
fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({
  hotkey: 'Ctrl+Alt+Shift+F12',
  theme: 'dark',
  lang: 'en',
  pollSeconds: 2,
  checkForUpdates: false,
  accounts: [{ id: 'antigravity-1', type: 'antigravity' }],
}));

process.on('uncaughtException', err => { trace('fatal', { message: err.message }); app.exit(1); });
process.on('unhandledRejection', err => { trace('fatal', { message: err?.message || String(err) }); app.exit(1); });

require(path.join(worktree, 'main.js'));

app.whenReady().then(async () => {
  const win = BrowserWindow.getAllWindows()[0];
  if (win && win.webContents.isLoading()) await new Promise(r => win.webContents.once('did-finish-load', r));

  trace('phase1-start');
  const auto = app.getLoginItemSettings({ path: process.execPath, args: [path.resolve(worktree)] });
  trace('phase1-autostart', { openAtLogin: auto.openAtLogin });
  await new Promise(r => setTimeout(r, 4500));
  trace('phase1-end');

  let resolveSettle;
  const settled = new Promise(r => { resolveSettle = r; });
  const origSend = win.webContents.send.bind(win.webContents);
  win.webContents.send = (channel, payload) => {
    if (channel === 'state') {
      const ag = payload?.list?.find(x => x.id === 'antigravity-1');
      if (ag && ag.loading === false && (ag.windows?.length > 0 || ag.error)) {
        resolveSettle({ loggedIn: !!ag.loggedIn, windows: ag.windows?.length || 0, error: ag.error || null });
      }
    }
    return origSend(channel, payload);
  };

  trace('phase2-open-meter');
  app.emit('second-instance');
  const outcome = await Promise.race([settled, new Promise(r => setTimeout(() => r({ harnessTimeout: true }), 20000))]);
  trace('phase2-settled', outcome);

  await new Promise(r => setTimeout(r, 2500));
  win.hide();
  trace('phase3-quit');
  app.quit();
});
'@ | Set-Content -Path $realHarness -Encoding utf8

    $resB = Invoke-GuiMonitor -Label 'real_gui' -ScriptPath $realHarness -PostWaitMs 2500
    $rB = $resB.Report
    $tPhase1End = ($resB.Traces | Where-Object { $_.event -eq 'phase1-end' } | Select-Object -First 1).ts - $rB.epochStart
    $phase1NonElectron = @($rB.procs | Where-Object { $_.name -ne 'electron.exe' -and $_.firstMs -lt $tPhase1End })
    $phase2Procs = @($rB.procs | Where-Object { $_.name -ne 'electron.exe' -and $_.firstMs -ge $tPhase1End })
    $aliveAfterB = @($rB.procs | Where-Object { $_.alive })
    $settledEv = $resB.Traces | Where-Object { $_.event -eq 'phase2-settled' } | Select-Object -First 1

    Write-Output ("  Exit={0} OwnCW=0x{1:X} Phase1NonElectron={2} Phase2NonElectron={3} AliveAfter={4} WTDelta={5} OCDelta={6}" -f `
      $rB.exitCode, $rB.ownCW, $phase1NonElectron.Count, $phase2Procs.Count, $aliveAfterB.Count, ($rB.peakWT - $rB.baseWT), ($rB.peakOC - $rB.baseOC))
    Write-Output ("  QuotaResult: loggedIn={0} windows={1} error={2}" -f $settledEv.loggedIn, $settledEv.windows, $settledEv.error)
    foreach ($p in $phase2Procs) {
      Write-Output ("    Phase2 Proc: PID={0,-6} PPID={1,-6} Name={2,-16} [{3,5}..{4,5}ms] Alive={5} AttOk={6} AttFail={7}(err={8}) CW=0x{9:X}" -f `
        $p.pid, $p.ppid, $p.name, $p.firstMs, $p.lastMs, $p.alive, $p.attOk, $p.attFail, $p.lastErr, $p.cw)
    }
    if ($rB.exitCode -ne 0) { throw "Suite B failed with exitCode=$($rB.exitCode)" }
    if ($phase1NonElectron.Count -ne 0) { throw "Phase 1 (periodic poll/tray/autostart) spawned unexpected non-Electron processes" }
    if ($aliveAfterB.Count -ne 0) { throw "Suite B left $($aliveAfterB.Count) lingering task-owned process(es)" }
    if (-not $settledEv.loggedIn -and -not $settledEv.error) { throw "Suite B did not surface quota or error in meter" }

    # 5. Suite C: Real agy usage --json interrupted by timeout and app quit
    Write-Output "`n=== SUITE C: Real agy usage --json Timeout & App Quit Cleanup ==="
    $realInterruptHarness = Join-Path $qaDir 'suite_c_real_interrupt.cjs'
    @'
const { app } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const worktree = process.env.TOKENMETER_WORKTREE;
const traceFile = process.env.TOKENMETER_TRACE_FILE;
const mode = process.env.SUITE_MODE;
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'tm-qa-int-')));
const trace = (event, extra = {}) => fs.appendFileSync(traceFile, JSON.stringify({ ts: Date.now(), event, ...extra }) + '\n');

app.whenReady().then(async () => {
  const ag = require(path.join(worktree, 'antigravity.js'));
  const cli = ag._test.findCli();
  if (!cli) { trace('skip-no-cli'); app.quit(); return; }
  if (mode === 'timeout') {
    try {
      await ag._test.runUsageCli(cli, { timeoutMs: 1200 });
      trace('finished-before-timeout');
    } catch (e) {
      trace('timeout-caught', { code: e.code, active: ag._test.activeChildren.size });
      assert.equal(ag._test.activeChildren.size, 0);
    }
    app.quit();
  } else if (mode === 'quit') {
    ag._test.runUsageCli(cli, { timeoutMs: 15000 }).catch(() => {});
    await new Promise(r => setTimeout(r, 1200));
    trace('quit-cleanup', { activeBefore: ag._test.activeChildren.size });
    ag.cleanup();
    assert.equal(ag._test.activeChildren.size, 0);
    app.quit();
  }
});
'@ | Set-Content -Path $realInterruptHarness -Encoding utf8

    foreach ($im in @('timeout', 'quit')) {
      $resC = Invoke-GuiMonitor -Label "real_$im" -ScriptPath $realInterruptHarness -ExtraEnv @{ SUITE_MODE = $im } -PostWaitMs 2000
      $rC = $resC.Report
      $aliveC = @($rC.procs | Where-Object { $_.alive })
      $nonElectronC = @($rC.procs | Where-Object { $_.name -ne 'electron.exe' })
      Write-Output ("  [real-{0,-7}] Exit={1} NonElectronProcs={2} AliveAfter={3} WTDelta={4} OCDelta={5} PeerAlive={6}" -f `
        $im, $rC.exitCode, $nonElectronC.Count, $aliveC.Count, ($rC.peakWT - $rC.baseWT), ($rC.peakOC - $rC.baseOC), (-not $peer.HasExited))
      foreach ($p in $nonElectronC) {
        Write-Output ("    Proc: PID={0,-6} PPID={1,-6} Name={2,-16} [{3,5}..{4,5}ms] Alive={5} CW=0x{6:X}" -f $p.pid, $p.ppid, $p.name, $p.firstMs, $p.lastMs, $p.alive, $p.cw)
      }
      if ($rC.exitCode -ne 0) { throw "Suite C ($im) failed with exitCode=$($rC.exitCode)" }
      if ($aliveC.Count -ne 0) { throw "Suite C ($im) left $($aliveC.Count) lingering task-owned process(es)" }
      if ($peer.HasExited) { throw "Suite C ($im) interfered with unrelated peer process" }
    }

    Write-Output "`nALL WINDOWS GUI VERIFICATION SUITES PASSED."
  } finally {
    if ($peer -and -not $peer.HasExited) {
      try { Stop-Process -Id $peer.Id -Force -ErrorAction SilentlyContinue } catch {}
    }
  }
} finally {
  Remove-Item -Path $qaDir -Recurse -Force -ErrorAction SilentlyContinue
}
