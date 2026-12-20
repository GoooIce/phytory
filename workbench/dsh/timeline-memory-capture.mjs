/**
 * Cross-platform Desktop Timeline Memory Capture Adapters & 4-Gate Scheduler
 * (ADR-0040 §3 / ADR-0041).
 *
 * Parity contract across `darwin-arm64` (AX tree + Apple Vision offline OCR)
 * and `win32-x64` (UI Automation + Windows.Media.Ocr WinRT offline OCR) with
 * zero additional OCR models and zero added signed binaries / core PEs.
 *
 * Capture loop enforces four strict gates before any capture work:
 *   1. Enabled & not safeMode
 *   2. Not globally paused
 *   3. Non-empty explicit user whitelist AND foreground app matches whitelist
 *   4. Minimum sample throttling interval
 */
import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import {
  DEFAULT_TIMELINE_CAPTURE_INTERVAL_MS,
  DEFAULT_TIMELINE_FRAME_DIFF_THRESHOLD,
  DEFAULT_TIMELINE_MAX_FRAME_BYTES,
  DEFAULT_TIMELINE_THUMBNAIL_MAX_WIDTH,
  computeByteFingerprintDiff,
  computeLumaGridDifference,
  matchesTimelineAppWhitelist,
  normalizeTimelineAppIdentity,
} from '../../packages/workbench-protocols/src/timeline-memory-contract.mjs'

const execFileAsync = promisify(execFile)
const DEFAULT_CMD_TIMEOUT_MS = 6_000
const DEFAULT_MIN_AX_CHARS_FOR_OCR_SKIP = 16
const MAX_EXEC_STDOUT_BYTES = 4 * 1024 * 1024

function defaultExecFile(bin, args, options = {}) {
  return execFileAsync(bin, args, {
    timeout: DEFAULT_CMD_TIMEOUT_MS,
    maxBuffer: MAX_EXEC_STDOUT_BYTES,
    windowsHide: true,
    ...options,
  })
}

function parseJsonSafe(raw, fallback = null) {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim()
  if (!trimmed) return fallback
  try {
    return JSON.parse(trimmed)
  } catch {
    return fallback
  }
}

function parseImageDimensions(bytes) {
  if (!bytes || bytes.byteLength < 10) return null
  const buf = bytes instanceof Uint8Array
    ? bytes
    : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // PNG: 8-byte signature + IHDR chunk (width at 16..19, height at 20..23)
  if (
    buf.byteLength >= 24
    && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) {
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
    const width = view.getUint32(16, false)
    const height = view.getUint32(20, false)
    if (width > 0 && height > 0) return { width, height }
    return null
  }
  // JPEG: SOI (FF D8), scan marker segments for SOF0..SOF15 (excluding DHT C4, JPG C8, DAC CC)
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2
    while (offset + 4 <= buf.byteLength) {
      while (offset < buf.byteLength && buf[offset] !== 0xff) offset += 1
      while (offset < buf.byteLength && buf[offset] === 0xff) offset += 1
      if (offset >= buf.byteLength) break
      const marker = buf[offset]
      offset += 1
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue
      }
      if (offset + 2 > buf.byteLength) break
      const segLen = (buf[offset] << 8) | buf[offset + 1]
      if (segLen < 2 || offset + segLen > buf.byteLength) break
      const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
      if (isSof && segLen >= 7 && offset + 7 <= buf.byteLength) {
        const height = (buf[offset + 3] << 8) | buf[offset + 4]
        const width = (buf[offset + 5] << 8) | buf[offset + 6]
        if (width > 0 && height > 0) return { width, height }
        return null
      }
      offset += segLen
    }
  }
  return null
}

function isSameForegroundTarget(a, b) {
  if (!a || !b) return false
  const idA = String(a.appId || a.appName || '').trim().toLowerCase()
  const idB = String(b.appId || b.appName || '').trim().toLowerCase()
  if (!idA || idA !== idB) return false
  const widA = Number.isInteger(a.windowId) && a.windowId > 0 ? a.windowId : (Number.isInteger(a.hwnd) && a.hwnd > 0 ? a.hwnd : null)
  const widB = Number.isInteger(b.windowId) && b.windowId > 0 ? b.windowId : (Number.isInteger(b.hwnd) && b.hwnd > 0 ? b.hwnd : null)
  if (widA !== null && widB !== null && widA !== widB) return false
  return true
}

function normalizeSelectableAppsList(rawList) {
  if (!Array.isArray(rawList)) return []
  const byKey = new Map()
  for (const item of rawList) {
    const id = normalizeTimelineAppIdentity(item)
    if (!id) continue
    const key = id.appName.toLowerCase()
    const prev = byKey.get(key)
    const running = Boolean(item?.running) || Boolean(prev?.running)
    const installed = Boolean(item?.installed) || Boolean(prev?.installed)
    byKey.set(key, {
      appId: prev?.appId || id.appId,
      appName: prev?.appName || id.appName,
      ...(running ? { running: true } : {}),
      ...(installed ? { installed: true } : {}),
    })
  }
  return [...byKey.values()].sort((a, b) => {
    if (Boolean(b.running) !== Boolean(a.running)) return b.running ? 1 : -1
    return a.appName.localeCompare(b.appName)
  })
}

// ── macOS Adapter (AX tree + Apple Vision offline OCR via system osascript) ──

const MAC_LIST_APPS_JXA = `
ObjC.import('AppKit');
var ws = $.NSWorkspace.sharedWorkspace;
var apps = ws.runningApplications;
var out = [];
for (var i = 0; i < apps.count; i++) {
  var a = apps.objectAtIndex(i);
  if (a.activationPolicy !== $.NSApplicationActivationPolicyRegular) continue;
  var name = ObjC.unwrap(a.localizedName) || '';
  var bid = ObjC.unwrap(a.bundleIdentifier) || name;
  if (name) out.push({ appId: bid, appName: name, running: true });
}
JSON.stringify(out);
`.trim()

const MAC_FOREGROUND_WINDOW_JXA = `
ObjC.import('AppKit');
ObjC.import('CoreGraphics');
var app = $.NSWorkspace.sharedWorkspace.frontmostApplication;
if (!app) {
  'null';
} else {
  var appName = ObjC.unwrap(app.localizedName) || '';
  var appId = ObjC.unwrap(app.bundleIdentifier) || appName;
  var pid = Number(app.processIdentifier) || 0;
  var windowTitle = '';
  var windowId = 0;
  try {
    var opts = $.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements;
    var winList = ObjC.castRefToObject($.CGWindowListCopyWindowInfo(opts, $.kCGNullWindowID));
    if (winList) {
      for (var i = 0; i < winList.count; i++) {
        var info = winList.objectAtIndex(i);
        var ownerPid = Number(ObjC.unwrap(info.objectForKey('kCGWindowOwnerPID')) || 0);
        var layer = Number(ObjC.unwrap(info.objectForKey('kCGWindowLayer')) || 0);
        if (ownerPid === pid && layer === 0) {
          var wid = Number(ObjC.unwrap(info.objectForKey('kCGWindowNumber')) || 0);
          var bounds = info.objectForKey('kCGWindowBounds');
          var bw = bounds ? Number(ObjC.unwrap(bounds.objectForKey('Width')) || 0) : 0;
          var bh = bounds ? Number(ObjC.unwrap(bounds.objectForKey('Height')) || 0) : 0;
          if (wid > 0 && bw > 0 && bh > 0) {
            windowId = wid;
            var cgName = ObjC.unwrap(info.objectForKey('kCGWindowName')) || '';
            if (cgName) windowTitle = String(cgName);
            break;
          }
        }
      }
    }
  } catch (e) {}
  if (!windowTitle) {
    try {
      var se = Application('System Events');
      var procs = se.applicationProcesses.whose({ unixId: pid });
      if (procs.length > 0 && procs[0].windows.length > 0) {
        windowTitle = String(procs[0].windows[0].name() || '');
      }
    } catch (e) {}
  }
  JSON.stringify({ appId: appId, appName: appName, windowTitle: windowTitle, pid: pid, windowId: windowId });
}
`.trim()

const MAC_AX_TEXT_JXA = `
function run(argv) {
  var pid = Number(argv[0] || 0);
  var out = [];
  var visited = 0;
  var MAX_NODES = 220;
  var MAX_CHARS = 12000;
  var totalChars = 0;
  var TEXT_ROLES = {
    AXStaticText: true,
    AXTextArea: true,
    AXTextField: true,
    AXHeading: true,
    AXCell: true,
    AXButton: true,
    AXLink: true
  };
  function collect(el, depth) {
    if (depth > 6 || visited >= MAX_NODES || totalChars >= MAX_CHARS) return;
    visited += 1;
    try {
      var role = String(el.role() || '');
      if (TEXT_ROLES[role]) {
        var val = '';
        try { val = String(el.value() || ''); } catch (e) {}
        if (!val) {
          try { val = String(el.title() || ''); } catch (e) {}
        }
        val = val.replace(/\\s+/g, ' ').trim();
        if (val) {
          out.push(val);
          totalChars += val.length + 1;
        }
      }
      var children = el.uiElements();
      for (var i = 0; i < children.length && visited < MAX_NODES && totalChars < MAX_CHARS; i++) {
        collect(children[i], depth + 1);
      }
    } catch (e) {}
  }
  try {
    var se = Application('System Events');
    var procs = pid > 0
      ? se.applicationProcesses.whose({ unixId: pid })
      : se.applicationProcesses.whose({ frontmost: true });
    if (procs.length > 0 && procs[0].windows.length > 0) {
      collect(procs[0].windows[0], 0);
    }
  } catch (e) {}
  return out.join('\\n');
}
`.trim()

const MAC_VISION_OCR_JXA = `
function run(argv) {
  var imgPath = String(argv[0] || '');
  if (!imgPath) return '';
  ObjC.import('Foundation');
  ObjC.import('Vision');
  var url = $.NSURL.fileURLWithPath(imgPath);
  var handler = $.VNImageRequestHandler.alloc.initWithURLOptions(url, $.NSDictionary.dictionary);
  var req = $.VNRecognizeTextRequest.alloc.init;
  req.recognitionLevel = $.VNRequestTextRecognitionLevelAccurate;
  req.usesLanguageCorrection = true;
  req.recognitionLanguages = $(['zh-Hans', 'en-US']);
  var errPtr = Ref();
  var ok = handler.performRequestsError($([req]), errPtr);
  if (!ok) return '';
  var results = req.results;
  var lines = [];
  if (results) {
    for (var i = 0; i < results.count; i++) {
      var obs = results.objectAtIndex(i);
      var cands = obs.topCandidates(1);
      if (cands && cands.count > 0) {
        var txt = ObjC.unwrap(cands.objectAtIndex(0).string) || '';
        if (txt.trim()) lines.push(txt.trim());
      }
    }
  }
  return lines.join('\\n');
}
`.trim()

export function createMacOsTimelineCaptureAdapter({
  execFileFn = defaultExecFile,
  applicationsDir = '/Applications',
  readdirFn = readdir,
} = {}) {
  return {
    platform: 'darwin',
    async listSelectableApps() {
      const running = []
      try {
        const { stdout } = await execFileFn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', MAC_LIST_APPS_JXA])
        const parsed = parseJsonSafe(stdout, [])
        if (Array.isArray(parsed)) running.push(...parsed)
      } catch {
        /* graceful fallback when osascript unavailable */
      }
      const installed = []
      if (typeof applicationsDir === 'string' && applicationsDir) {
        try {
          const entries = await readdirFn(applicationsDir, { withFileTypes: true })
          for (const entry of entries) {
            if (!entry.name.endsWith('.app')) continue
            const appName = entry.name.slice(0, -4).trim()
            if (appName) installed.push({ appId: appName, appName, installed: true })
          }
        } catch {
          /* ignore unreadable /Applications */
        }
      }
      return normalizeSelectableAppsList([...running, ...installed])
    },

    async getForegroundWindow() {
      try {
        const { stdout } = await execFileFn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', MAC_FOREGROUND_WINDOW_JXA])
        const parsed = parseJsonSafe(stdout, null)
        const id = normalizeTimelineAppIdentity(parsed)
        if (!id) return null
        return {
          appId: id.appId,
          appName: id.appName,
          windowTitle: typeof parsed?.windowTitle === 'string' ? parsed.windowTitle : '',
          ...(typeof parsed?.pid === 'number' && parsed.pid > 0 ? { pid: parsed.pid } : {}),
          ...(typeof parsed?.windowId === 'number' && parsed.windowId > 0 ? { windowId: parsed.windowId } : {}),
        }
      } catch {
        return null
      }
    },

    async extractAccessibilityText(windowInfo) {
      try {
        const pidArg = windowInfo?.pid ? String(windowInfo.pid) : '0'
        const { stdout } = await execFileFn('/usr/bin/osascript', [
          '-l', 'JavaScript', '-e', MAC_AX_TEXT_JXA, '--', pidArg,
        ])
        return typeof stdout === 'string' ? stdout.trim() : ''
      } catch {
        return ''
      }
    },

    async captureWindowFrame(windowInfo, { maxWidth = DEFAULT_TIMELINE_THUMBNAIL_MAX_WIDTH } = {}) {
      const windowId = windowInfo?.windowId
      if (typeof windowId !== 'number' || !Number.isInteger(windowId) || windowId <= 0) {
        return null
      }
      let tempDir = null
      try {
        tempDir = await mkdtemp(join(tmpdir(), 'phytory-tm-frame-'))
        const imgPath = join(tempDir, 'frame.jpg')
        const capArgs = ['-x', '-t', 'jpg', '-l', String(windowId), imgPath]
        await execFileFn('/usr/sbin/screencapture', capArgs)
        const widthCap = Math.max(320, Math.min(1920, Math.trunc(maxWidth) || DEFAULT_TIMELINE_THUMBNAIL_MAX_WIDTH))
        await execFileFn('/usr/bin/sips', ['-Z', String(widthCap), '-s', 'formatOptions', '70', imgPath]).catch(() => {})
        const bytes = await readFile(imgPath)
        if (!bytes || bytes.byteLength === 0) return null
        const outBytes = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        const dims = parseImageDimensions(outBytes)
        return {
          bytes: outBytes,
          mediaType: 'image/jpeg',
          width: dims?.width ?? null,
          height: dims?.height ?? null,
        }
      } catch {
        return null
      } finally {
        if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {})
      }
    },

    async extractOcrText(frame) {
      if (!frame?.bytes || frame.bytes.byteLength === 0) return ''
      let tempDir = null
      try {
        tempDir = await mkdtemp(join(tmpdir(), 'phytory-tm-ocr-'))
        const ext = frame.mediaType === 'image/png' ? '.png' : '.jpg'
        const imgPath = join(tempDir, `ocr${ext}`)
        await writeFile(imgPath, frame.bytes, { mode: 0o600 })
        const { stdout } = await execFileFn('/usr/bin/osascript', [
          '-l', 'JavaScript', '-e', MAC_VISION_OCR_JXA, '--', imgPath,
        ])
        return typeof stdout === 'string' ? stdout.trim() : ''
      } catch {
        return ''
      } finally {
        if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {})
      }
    },
  }
}

// ── Windows Adapter (UIA + Windows.Media.Ocr WinRT via system PowerShell) ────

const WIN_LIST_APPS_PS = `
$apps = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | ForEach-Object {
  [PSCustomObject]@{ appId = ($_.ProcessName + '.exe'); appName = $_.ProcessName; running = $true }
}
$apps | ConvertTo-Json -Compress
`.trim()

const WIN_FOREGROUND_WINDOW_PS = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class PhytoryWinFg {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
}
"@
$h = [PhytoryWinFg]::GetForegroundWindow()
if ($h -eq [IntPtr]::Zero) { 'null'; exit 0 }
[uint32]$procId = 0
[void][PhytoryWinFg]::GetWindowThreadProcessId($h, [ref]$procId)
$sb = New-Object System.Text.StringBuilder 512
[void][PhytoryWinFg]::GetWindowText($h, $sb, 512)
$p = Get-Process -Id $procId -ErrorAction SilentlyContinue
if (-not $p) { 'null'; exit 0 }
[PSCustomObject]@{
  appId = ($p.ProcessName + '.exe')
  appName = $p.ProcessName
  windowTitle = $sb.ToString()
  pid = [int]$procId
  hwnd = [int64]$h.ToInt64()
} | ConvertTo-Json -Compress
`.trim()

const WIN_UIA_TEXT_PS = `
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
# System.Windows.Automation focused window tree walk
$root = [System.Windows.Automation.AutomationElement]::FocusedElement
if ($null -eq $root) { exit 0 }
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
while ($null -ne $root) {
  $parent = $walker.GetParent($root)
  if ($null -eq $parent -or $parent.Current.ControlType -eq [System.Windows.Automation.ControlType]::Desktop) { break }
  $root = $parent
}
$cond = [System.Windows.Automation.Condition]::TrueCondition
$els = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
$lines = New-Object System.Collections.Generic.List[string]
$limit = [Math]::Min($els.Count, 220)
for ($i = 0; $i -lt $limit; $i++) {
  $name = $els[$i].Current.Name
  if (-not [string]::IsNullOrWhiteSpace($name)) { $lines.Add($name.Trim()) }
}
$lines -join "\`n"
`.trim()

const WIN_OCR_PS = `
$imgPath = $env:PHYTORY_TM_OCR_PATH
if ([string]::IsNullOrWhiteSpace($imgPath)) { exit 0 }
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[void][Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType=WindowsRuntime]
[void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) { exit 0 }
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function AwaitOp($op, $t) { $asTaskGeneric.MakeGenericMethod($t).Invoke($null, @($op)).GetAwaiter().GetResult() }
$file = AwaitOp ([Windows.Storage.StorageFile]::GetFileFromPathAsync($imgPath)) ([Windows.Storage.StorageFile])
$stream = AwaitOp ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = AwaitOp ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = AwaitOp ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$res = AwaitOp ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$res.Text
`.trim()

const WIN_CAPTURE_FRAME_PS = `
$outPath = $env:PHYTORY_TM_FRAME_PATH
$maxW = [int]($env:PHYTORY_TM_MAX_WIDTH)
if ($maxW -lt 320) { $maxW = 960 }
$hwndRaw = $env:PHYTORY_TM_HWND
if ([string]::IsNullOrWhiteSpace($hwndRaw)) { exit 0 }
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class PhytoryWinCap {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
}
"@
$hWnd = [IntPtr]([int64]$hwndRaw)
if ($hWnd -eq [IntPtr]::Zero -or [PhytoryWinCap]::GetForegroundWindow() -ne $hWnd) { exit 0 }
$rect = New-Object PhytoryWinCap+RECT
if (-not [PhytoryWinCap]::GetWindowRect($hWnd, [ref]$rect)) { exit 0 }
$srcW = $rect.Right - $rect.Left
$srcH = $rect.Bottom - $rect.Top
if ($srcW -le 0 -or $srcH -le 0) { exit 0 }
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap($srcW, $srcH)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($rect.Left, $rect.Top, 0, 0, (New-Object System.Drawing.Size($srcW, $srcH)))
$scale = [Math]::Min(1.0, ($maxW / [double]$srcW))
$w = [Math]::Max(1, [int]([Math]::Round($srcW * $scale)))
$h = [Math]::Max(1, [int]([Math]::Round($srcH * $scale)))
$scaled = New-Object System.Drawing.Bitmap($bmp, $w, $h)
$scaled.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Jpeg)
$g.Dispose(); $bmp.Dispose(); $scaled.Dispose()
"$w,$h"
`.trim()

export function createWindowsTimelineCaptureAdapter({
  execFileFn = defaultExecFile,
} = {}) {
  const runPs = (script, extraEnv = {}) => execFileFn('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script,
  ], {
    env: { ...process.env, ...extraEnv },
  })

  return {
    platform: 'win32',
    async listSelectableApps() {
      try {
        const { stdout } = await runPs(WIN_LIST_APPS_PS)
        const parsed = parseJsonSafe(stdout, [])
        const list = Array.isArray(parsed) ? parsed : (parsed ? [parsed] : [])
        return normalizeSelectableAppsList(list)
      } catch {
        return []
      }
    },

    async getForegroundWindow() {
      try {
        const { stdout } = await runPs(WIN_FOREGROUND_WINDOW_PS)
        const parsed = parseJsonSafe(stdout, null)
        const id = normalizeTimelineAppIdentity(parsed)
        if (!id) return null
        return {
          appId: id.appId,
          appName: id.appName,
          windowTitle: typeof parsed?.windowTitle === 'string' ? parsed.windowTitle : '',
          ...(typeof parsed?.pid === 'number' && parsed.pid > 0 ? { pid: parsed.pid } : {}),
          ...(typeof parsed?.hwnd === 'number' && Number.isSafeInteger(parsed.hwnd) && parsed.hwnd > 0
            ? { hwnd: parsed.hwnd, windowId: parsed.hwnd }
            : {}),
        }
      } catch {
        return null
      }
    },

    async extractAccessibilityText() {
      try {
        const { stdout } = await runPs(WIN_UIA_TEXT_PS)
        return typeof stdout === 'string' ? stdout.trim() : ''
      } catch {
        return ''
      }
    },

    async captureWindowFrame(windowInfo, { maxWidth = DEFAULT_TIMELINE_THUMBNAIL_MAX_WIDTH } = {}) {
      const rawHwnd = windowInfo?.hwnd ?? windowInfo?.windowId
      if (typeof rawHwnd !== 'number' || !Number.isSafeInteger(rawHwnd) || rawHwnd <= 0) {
        return null
      }
      let tempDir = null
      try {
        tempDir = await mkdtemp(join(tmpdir(), 'phytory-tm-frame-'))
        const imgPath = join(tempDir, 'frame.jpg')
        const widthCap = Math.max(320, Math.min(1920, Math.trunc(maxWidth) || DEFAULT_TIMELINE_THUMBNAIL_MAX_WIDTH))
        const { stdout } = await runPs(WIN_CAPTURE_FRAME_PS, {
          PHYTORY_TM_FRAME_PATH: imgPath,
          PHYTORY_TM_MAX_WIDTH: String(widthCap),
          PHYTORY_TM_HWND: String(rawHwnd),
        })
        const bytes = await readFile(imgPath)
        if (!bytes || bytes.byteLength === 0) return null
        const outBytes = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        const dims = parseImageDimensions(outBytes)
        const [rawW, rawH] = String(stdout ?? '').trim().split(',').map(Number)
        return {
          bytes: outBytes,
          mediaType: 'image/jpeg',
          width: dims?.width ?? (Number.isInteger(rawW) && rawW > 0 ? rawW : null),
          height: dims?.height ?? (Number.isInteger(rawH) && rawH > 0 ? rawH : null),
        }
      } catch {
        return null
      } finally {
        if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {})
      }
    },

    async extractOcrText(frame) {
      if (!frame?.bytes || frame.bytes.byteLength === 0) return ''
      let tempDir = null
      try {
        tempDir = await mkdtemp(join(tmpdir(), 'phytory-tm-ocr-'))
        const ext = frame.mediaType === 'image/png' ? '.png' : '.jpg'
        const imgPath = join(tempDir, `ocr${ext}`)
        await writeFile(imgPath, frame.bytes, { mode: 0o600 })
        const { stdout } = await runPs(WIN_OCR_PS, { PHYTORY_TM_OCR_PATH: imgPath })
        return typeof stdout === 'string' ? stdout.trim() : ''
      } catch {
        return ''
      } finally {
        if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {})
      }
    },
  }
}

export function createPlatformTimelineCaptureAdapter({
  platform = process.platform,
  execFileFn = defaultExecFile,
} = {}) {
  if (platform === 'darwin') {
    return createMacOsTimelineCaptureAdapter({ execFileFn })
  }
  if (platform === 'win32') {
    return createWindowsTimelineCaptureAdapter({ execFileFn })
  }
  return {
    platform,
    async listSelectableApps() {
      return []
    },
    async getForegroundWindow() {
      return null
    },
    async extractAccessibilityText() {
      return ''
    },
    async captureWindowFrame() {
      return null
    },
    async extractOcrText() {
      return ''
    },
  }
}

// ── Four-Gate Whitelist Capture Scheduler ────────────────────────────────────

export function createTimelineMemoryCaptureScheduler({
  store,
  adapter = createPlatformTimelineCaptureAdapter(),
  nowFn = () => Date.now(),
  enabled = false,
  paused = false,
  safeMode = false,
  whitelist = [],
  captureIntervalMs = DEFAULT_TIMELINE_CAPTURE_INTERVAL_MS,
  frameDiffThreshold = DEFAULT_TIMELINE_FRAME_DIFF_THRESHOLD,
  thumbnailMaxWidth = DEFAULT_TIMELINE_THUMBNAIL_MAX_WIDTH,
  maxFrameBytes = DEFAULT_TIMELINE_MAX_FRAME_BYTES,
  minAxCharsForOcrSkip = DEFAULT_MIN_AX_CHARS_FOR_OCR_SKIP,
} = {}) {
  let isEnabled = !Boolean(safeMode) && Boolean(enabled)
  let isPaused = Boolean(paused)
  const isSafeMode = Boolean(safeMode)
  let currentWhitelist = Array.isArray(whitelist) ? [...whitelist] : []
  let intervalMs = Number.isFinite(captureIntervalMs) && captureIntervalMs >= 100
    ? Math.trunc(captureIntervalMs)
    : DEFAULT_TIMELINE_CAPTURE_INTERVAL_MS

  let lastAttemptMs = -Infinity
  let timer = null
  let inFlight = false
  const lastFrameBaselineByApp = new Map()
  const lastTextByApp = new Map()

  function getState() {
    return {
      enabled: isEnabled,
      paused: isPaused,
      safeMode: isSafeMode,
      capturing: Boolean(isEnabled && !isPaused && !isSafeMode && currentWhitelist.length > 0),
      whitelist: [...currentWhitelist],
      captureIntervalMs: intervalMs,
      platform: adapter?.platform ?? process.platform,
    }
  }

  function updateConfig({
    enabled: nextEnabled,
    paused: nextPaused,
    whitelist: nextWhitelist,
    captureIntervalMs: nextIntervalMs,
  } = {}) {
    if (typeof nextEnabled === 'boolean') {
      isEnabled = !isSafeMode && nextEnabled
    }
    if (typeof nextPaused === 'boolean') {
      isPaused = nextPaused
    }
    if (Array.isArray(nextWhitelist)) {
      currentWhitelist = nextWhitelist.filter((item) => typeof item === 'string' && item.trim() !== '').map((s) => s.trim())
    }
    if (typeof nextIntervalMs === 'number' && Number.isFinite(nextIntervalMs) && nextIntervalMs >= 100) {
      intervalMs = Math.trunc(nextIntervalMs)
    }
    if (!isEnabled || isPaused || isSafeMode) {
      stop()
    }
    return getState()
  }

  async function tick() {
    if (inFlight) return { captured: false, reason: 'busy' }
    // Gate 1: feature enabled & not safeMode
    if (!isEnabled || isSafeMode) {
      return { captured: false, reason: 'disabled' }
    }
    // Gate 2: not globally paused
    if (isPaused) {
      return { captured: false, reason: 'paused' }
    }
    // Gate 3a: non-empty explicit whitelist (zero OS probes when empty!)
    if (currentWhitelist.length === 0) {
      return { captured: false, reason: 'empty_whitelist' }
    }
    // Gate 4: sampling throttle
    const nowMs = Math.trunc(nowFn())
    if (nowMs - lastAttemptMs < intervalMs) {
      return { captured: false, reason: 'throttled' }
    }

    inFlight = true
    lastAttemptMs = nowMs
    try {
      const fg = await adapter.getForegroundWindow?.()
      if (!fg) {
        return { captured: false, reason: 'no_foreground_window' }
      }
      // Gate 3b: foreground app MUST match user whitelist (zero AX/frame/OCR for non-whitelisted apps!)
      if (!matchesTimelineAppWhitelist(fg, currentWhitelist)) {
        return { captured: false, reason: 'not_whitelisted', appName: fg.appName }
      }

      const appKey = (fg.appId || fg.appName).toLowerCase()
      const axBaseSource = adapter.platform === 'win32' ? 'uia' : 'ax'
      const windowTitle = typeof fg.windowTitle === 'string' ? fg.windowTitle.trim() : ''

      // 1. AX / UIA tree text extraction first
      let axText = ''
      try {
        const rawAx = await adapter.extractAccessibilityText?.(fg)
        axText = typeof rawAx === 'string' ? rawAx.trim() : ''
      } catch {
        axText = ''
      }
      const axNonSpaceLen = axText.replace(/\s+/g, '').length
      const needsOcrFallback = axNonSpaceLen < minAxCharsForOcrSkip

      // Re-verify foreground window & whitelist before capturing frame to avoid TOCTOU leak
      if (!isEnabled || isPaused || isSafeMode) {
        return { captured: false, reason: 'disabled' }
      }
      const fgBeforeFrame = await adapter.getForegroundWindow?.()
      if (
        !fgBeforeFrame
        || !matchesTimelineAppWhitelist(fgBeforeFrame, currentWhitelist)
        || !isSameForegroundTarget(fg, fgBeforeFrame)
      ) {
        return { captured: false, reason: 'foreground_changed' }
      }

      // 2. Capture window frame for visual change detection (and OCR fallback when needed)
      let frame = null
      try {
        frame = await adapter.captureWindowFrame?.(fgBeforeFrame, { maxWidth: thumbnailMaxWidth }) ?? null
      } catch {
        frame = null
      }

      // Re-verify foreground window remained whitelisted after frame capture
      if (frame) {
        const fgAfterFrame = await adapter.getForegroundWindow?.()
        if (
          !isEnabled
          || isPaused
          || isSafeMode
          || !fgAfterFrame
          || !matchesTimelineAppWhitelist(fgAfterFrame, currentWhitelist)
          || !isSameForegroundTarget(fg, fgAfterFrame)
        ) {
          return { captured: false, reason: 'foreground_changed' }
        }
      }

      // Compute lightweight visual change diff against previous saved keyframe baseline
      let frameDiff = 0
      let shouldSaveKeyframe = false
      if (frame?.bytes && frame.bytes.byteLength > 0 && frame.bytes.byteLength <= maxFrameBytes) {
        const prevBaseline = lastFrameBaselineByApp.get(appKey) ?? null
        frameDiff = frame.lumaGrid
          ? computeLumaGridDifference(prevBaseline?.lumaGrid ?? null, frame.lumaGrid)
          : computeByteFingerprintDiff(prevBaseline?.bytes ?? null, frame.bytes)
        if (!prevBaseline || frameDiff >= frameDiffThreshold) {
          shouldSaveKeyframe = true
        }
      }

      // 3. Native offline OCR fallback ONLY when AX text is missing or sparse
      let ocrText = ''
      if (needsOcrFallback && frame?.bytes && frame.bytes.byteLength > 0) {
        try {
          const rawOcr = await adapter.extractOcrText?.(frame, fg)
          ocrText = typeof rawOcr === 'string' ? rawOcr.trim() : ''
        } catch {
          ocrText = ''
        }
      }

      let combinedText = ''
      let textSource = axBaseSource
      if (axText && ocrText) {
        combinedText = `${axText}\n${ocrText}`
        textSource = `${axBaseSource}+ocr`
      } else if (axText) {
        combinedText = axText
        textSource = axBaseSource
      } else if (ocrText) {
        combinedText = ocrText
        textSource = 'ocr'
      }

      const prevTextSnap = lastTextByApp.get(appKey) ?? null
      const textChanged = !prevTextSnap
        || prevTextSnap.text !== combinedText
        || prevTextSnap.windowTitle !== windowTitle

      if (!shouldSaveKeyframe && (!combinedText || !textChanged)) {
        return { captured: false, reason: 'unchanged', frameDiff }
      }

      const ingestRes = await store.ingestCapture({
        appId: fg.appId,
        appName: fg.appName,
        windowTitle,
        text: combinedText,
        textSource,
        capturedAtMs: nowMs,
        ...(shouldSaveKeyframe
          ? {
              keyframe: {
                bytes: frame.bytes,
                mediaType: frame.mediaType ?? 'image/jpeg',
                width: frame.width,
                height: frame.height,
              },
            }
          : {}),
      })

      if (!ingestRes.stored) {
        return { captured: false, reason: ingestRes.reason ?? 'filtered' }
      }

      if (shouldSaveKeyframe) {
        lastFrameBaselineByApp.set(appKey, {
          ...(frame.lumaGrid ? { lumaGrid: Uint8Array.from(frame.lumaGrid) } : {}),
          bytes: Uint8Array.from(frame.bytes),
        })
      }
      lastTextByApp.set(appKey, { text: combinedText, windowTitle })

      return {
        captured: true,
        entryId: ingestRes.entryId,
        ...(ingestRes.keyframeId ? { keyframeId: ingestRes.keyframeId } : {}),
        appName: fg.appName,
        textSource,
        frameDiff,
      }
    } finally {
      inFlight = false
    }
  }

  function start() {
    if (timer || !isEnabled || isPaused || isSafeMode) return
    timer = setInterval(() => {
      void tick().catch(() => {})
    }, intervalMs)
    timer.unref?.()
  }

  function stop() {
    if (!timer) return
    clearInterval(timer)
    timer = null
  }

  function clearBaselines() {
    lastFrameBaselineByApp.clear()
    lastTextByApp.clear()
  }

  return {
    getState,
    updateConfig,
    tick,
    start,
    stop,
    clearBaselines,
    listSelectableApps: () => adapter.listSelectableApps?.() ?? Promise.resolve([]),
  }
}
