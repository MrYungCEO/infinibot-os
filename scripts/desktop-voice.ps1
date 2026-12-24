# InfiniBot voice desktop worker (Windows) — src/desktop/voice-desktop/windows.ts.
#
# A PERSISTENT worker: started once, it compiles the Win32 helpers one time and
# then answers one JSON request per stdin line with one JSON line on stdout:
#   in : {"id":1,"op":"monitors"}
#   out: {"id":1,"ok":true,"monitors":[...]}
# so a voice command pays ~20 ms per action instead of PowerShell start-up +
# Add-Type (~1.5 s) every time.
#
# DPI: the process opts into PER_MONITOR_AWARE_V2 before anything else, so
# monitor rects, window rects and SetWindowPos all use PHYSICAL pixels and stay
# consistent across mixed-DPI desks (a 4K at 150 % beside a 1080p at 100 %).
#
# Ops:
#   monitors                       → [{ device, x, y, width, height, workX…, dpi, scale, primary }]
#   windows                        → [{ hwnd, pid, app, title, x, y, width, height, minimized, maximized, focused, monitor }]  (Z-order, top first)
#   launch  { command, args[] , timeoutMs }  → { pid, window? }   (new top-level window diff)
#   focus | maximize | minimize | restore | close { hwnd }
#   move    { hwnd, device, position: maximized|left-half|right-half|keep }
#   rect    { hwnd }
#   click   { x, y, button, double }          (physical px)
#   type    { text, hwnd? }                    (SendInput KEYEVENTF_UNICODE)
#   key     { mods[], key, hwnd? }             (SendInput VK chord)
#   scroll  { dy, dx, x?, y? }                 (wheel notches; dy>0 = down)
#   screenshot { out, region? | device? }      (PNG, physical px)

$ErrorActionPreference = "Stop"

Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class IBVoiceDesk {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct MONITORINFOEX {
    public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string szDevice;
  }
  public delegate bool MonitorEnumProc(IntPtr hMon, IntPtr hdc, ref RECT r, IntPtr data);
  public delegate bool WindowEnumProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
  [DllImport("user32.dll")] public static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorEnumProc cb, IntPtr data);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool GetMonitorInfoW(IntPtr hMon, ref MONITORINFOEX mi);
  [DllImport("shcore.dll")] public static extern int GetDpiForMonitor(IntPtr hMon, int type, out uint dx, out uint dy);
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr hWnd, uint flags);
  [DllImport("user32.dll")] public static extern bool EnumWindows(WindowEnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern int GetWindowTextLengthW(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] public static extern int GetWindowLongW(IntPtr h, int i);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int dx, int dy, int data, UIntPtr extra);
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint n, INPUT[] inputs, int size);

  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION u; }

  /** Unicode text via KEYEVENTF_UNICODE: keyboard-layout independent. */
  public static void TypeUnicode(string text) {
    var list = new List<INPUT>();
    foreach (char c in text) {
      var down = new INPUT { type = 1 }; down.u.ki = new KEYBDINPUT { wScan = c, dwFlags = 0x0004 };
      var up = new INPUT { type = 1 }; up.u.ki = new KEYBDINPUT { wScan = c, dwFlags = 0x0004 | 0x0002 };
      list.Add(down); list.Add(up);
    }
    if (list.Count > 0) SendInput((uint)list.Count, list.ToArray(), Marshal.SizeOf(typeof(INPUT)));
  }

  public static void Chord(ushort[] mods, ushort vk) {
    var list = new List<INPUT>();
    foreach (var m in mods) { var d = new INPUT { type = 1 }; d.u.ki = new KEYBDINPUT { wVk = m }; list.Add(d); }
    var kd = new INPUT { type = 1 }; kd.u.ki = new KEYBDINPUT { wVk = vk }; list.Add(kd);
    var ku = new INPUT { type = 1 }; ku.u.ki = new KEYBDINPUT { wVk = vk, dwFlags = 0x0002 }; list.Add(ku);
    for (int i = mods.Length - 1; i >= 0; i--) { var u = new INPUT { type = 1 }; u.u.ki = new KEYBDINPUT { wVk = mods[i], dwFlags = 0x0002 }; list.Add(u); }
    SendInput((uint)list.Count, list.ToArray(), Marshal.SizeOf(typeof(INPUT)));
  }

  public static void Click(int x, int y, string button, bool dbl) {
    SetCursorPos(x, y);
    uint down = 0x0002, up = 0x0004;
    if (button == "right") { down = 0x0008; up = 0x0010; }
    else if (button == "middle") { down = 0x0020; up = 0x0040; }
    int n = dbl ? 2 : 1;
    for (int i = 0; i < n; i++) { mouse_event(down, 0, 0, 0, UIntPtr.Zero); mouse_event(up, 0, 0, 0, UIntPtr.Zero); }
  }

  public static void Wheel(int dy, int dx) {
    // WHEEL_DELTA = 120 per notch; positive wheel = away from the user (scroll UP).
    if (dy != 0) mouse_event(0x0800, 0, 0, -dy * 120, UIntPtr.Zero);
    if (dx != 0) mouse_event(0x01000, 0, 0, dx * 120, UIntPtr.Zero);
  }

  public class Mon { public string device; public int x, y, width, height, workX, workY, workWidth, workHeight; public uint dpi; public bool primary; }
  public class Win { public long hwnd; public uint pid; public string title; public int x, y, width, height; public bool minimized, maximized, focused; public string monitor; }

  public static List<Mon> Monitors() {
    var list = new List<Mon>();
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate (IntPtr h, IntPtr hdc, ref RECT r, IntPtr d) {
      var mi = new MONITORINFOEX(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFOEX));
      if (GetMonitorInfoW(h, ref mi)) {
        uint dx = 96, dy = 96;
        try { GetDpiForMonitor(h, 0, out dx, out dy); } catch {}
        list.Add(new Mon {
          device = mi.szDevice, x = mi.rcMonitor.Left, y = mi.rcMonitor.Top,
          width = mi.rcMonitor.Right - mi.rcMonitor.Left, height = mi.rcMonitor.Bottom - mi.rcMonitor.Top,
          workX = mi.rcWork.Left, workY = mi.rcWork.Top,
          workWidth = mi.rcWork.Right - mi.rcWork.Left, workHeight = mi.rcWork.Bottom - mi.rcWork.Top,
          dpi = dx, primary = (mi.dwFlags & 1) != 0 });
      }
      return true;
    }, IntPtr.Zero);
    return list;
  }

  static string MonitorOf(IntPtr h) {
    var hm = MonitorFromWindow(h, 2);
    var mi = new MONITORINFOEX(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFOEX));
    return GetMonitorInfoW(hm, ref mi) ? mi.szDevice : null;
  }

  public static Win Describe(IntPtr h) {
    RECT r;
    if (DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RECT))) != 0) GetWindowRect(h, out r);
    int len = GetWindowTextLengthW(h);
    var sb = new StringBuilder(len + 1); GetWindowTextW(h, sb, sb.Capacity);
    uint pid; GetWindowThreadProcessId(h, out pid);
    return new Win { hwnd = h.ToInt64(), pid = pid, title = sb.ToString(),
      x = r.Left, y = r.Top, width = r.Right - r.Left, height = r.Bottom - r.Top,
      minimized = IsIconic(h), maximized = IsZoomed(h), focused = GetForegroundWindow() == h,
      monitor = MonitorOf(h) };
  }

  public static List<Win> Windows() {
    var list = new List<Win>();
    EnumWindows(delegate (IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h)) return true;
      if (GetWindow(h, 4) != IntPtr.Zero) return true;              // owned (dialogs, tooltips)
      if ((GetWindowLongW(h, -20) & 0x80) != 0) return true;        // WS_EX_TOOLWINDOW
      int cloaked; if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
      if (GetWindowTextLengthW(h) == 0) return true;
      list.Add(Describe(h));
      return true;
    }, IntPtr.Zero);
    return list;
  }

  /** Foreground rights: a synthetic Alt tap lets SetForegroundWindow succeed from a background process. */
  public static bool Focus(IntPtr h) {
    if (IsIconic(h)) ShowWindow(h, 9);
    keybd_event(0x12, 0, 0, UIntPtr.Zero); keybd_event(0x12, 0, 2, UIntPtr.Zero);
    BringWindowToTop(h);
    return SetForegroundWindow(h);
  }
}
"@

# PER_MONITOR_AWARE_V2 = -4. Must run before any window / monitor call.
try { [void][IBVoiceDesk]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch {}

$procNames = @{}
function Get-AppName([uint32]$procId) {
  if ($procNames.ContainsKey($procId)) { return $procNames[$procId] }
  $name = ""
  try { $name = (Get-Process -Id $procId -ErrorAction Stop).ProcessName.ToLower() } catch {}
  $procNames[$procId] = $name
  return $name
}

function Win-Json($w) {
  return [ordered]@{
    hwnd = [string]$w.hwnd; pid = $w.pid; app = (Get-AppName $w.pid); title = $w.title
    x = $w.x; y = $w.y; width = $w.width; height = $w.height
    minimized = $w.minimized; maximized = $w.maximized; focused = $w.focused; monitor = $w.monitor
  }
}

function Get-Hwnd($req) {
  $h = [IntPtr]([int64]$req.hwnd)
  if (-not [IBVoiceDesk]::IsWindow($h)) { throw "window $($req.hwnd) no longer exists" }
  return $h
}

function Op-Move($req) {
  $h = Get-Hwnd $req
  $mon = [IBVoiceDesk]::Monitors() | Where-Object { $_.device -eq [string]$req.device } | Select-Object -First 1
  if (-not $mon) { throw "monitor $($req.device) is not connected" }
  $pos = [string]$req.position
  $wasMax = [IBVoiceDesk]::IsZoomed($h)
  # A maximized / minimized window ignores SetWindowPos: restore first.
  [void][IBVoiceDesk]::ShowWindow($h, 9)
  $x = $mon.workX; $y = $mon.workY; $w = $mon.workWidth; $hh = $mon.workHeight
  if ($pos -eq "left-half") { $w = [int]($mon.workWidth / 2) }
  elseif ($pos -eq "right-half") { $x = $mon.workX + [int]($mon.workWidth / 2); $w = $mon.workWidth - [int]($mon.workWidth / 2) }
  elseif ($pos -eq "keep") {
    $cur = [IBVoiceDesk]::Describe($h)
    $w = [Math]::Min($cur.width, $mon.workWidth); $hh = [Math]::Min($cur.height, $mon.workHeight)
    $x = $mon.workX + [int](($mon.workWidth - $w) / 2); $y = $mon.workY + [int](($mon.workHeight - $hh) / 2)
  }
  # SWP_NOZORDER | SWP_NOACTIVATE. Moving across monitors fires WM_DPICHANGED; a
  # second SetWindowPos settles the size at the target monitor's DPI.
  [void][IBVoiceDesk]::SetWindowPos($h, [IntPtr]::Zero, $x, $y, $w, $hh, 0x0014)
  [void][IBVoiceDesk]::SetWindowPos($h, [IntPtr]::Zero, $x, $y, $w, $hh, 0x0014)
  if ($pos -eq "maximized" -or ($pos -eq "keep" -and $wasMax)) { [void][IBVoiceDesk]::ShowWindow($h, 3) }
  [void][IBVoiceDesk]::Focus($h)
  return @{ window = (Win-Json ([IBVoiceDesk]::Describe($h))) }
}

function Op-Launch($req) {
  $before = @{}
  foreach ($w in [IBVoiceDesk]::Windows()) { $before[[string]$w.hwnd] = $true }
  $argList = @($req.args | ForEach-Object { [string]$_ })
  $p = if ($argList.Count) { Start-Process -FilePath ([string]$req.command) -ArgumentList $argList -PassThru } else { Start-Process -FilePath ([string]$req.command) -PassThru }
  $timeout = 8000
  if ($req.timeoutMs) { $timeout = [int]$req.timeoutMs }
  $deadline = [DateTime]::Now.AddMilliseconds($timeout)
  $match = [string]$req.matchApp
  while ([DateTime]::Now -lt $deadline) {
    Start-Sleep -Milliseconds 100
    foreach ($w in [IBVoiceDesk]::Windows()) {
      if ($before.ContainsKey([string]$w.hwnd)) { continue }
      $app = Get-AppName $w.pid
      if ($p -and $w.pid -eq $p.Id) { return @{ pid = $p.Id; window = (Win-Json $w) } }
      if (-not $match -or $app -match $match) { return @{ pid = $(if ($p) { $p.Id } else { 0 }); window = (Win-Json $w) } }
    }
  }
  return @{ pid = $(if ($p) { $p.Id } else { 0 }); note = "no window appeared yet" }
}

$VK = @{
  ctrl = 0x11; shift = 0x10; alt = 0x12; super = 0x5B
  enter = 0x0D; escape = 0x1B; tab = 0x09; space = 0x20; backspace = 0x08; delete = 0x2E
  home = 0x24; end = 0x23; pageup = 0x21; pagedown = 0x22; left = 0x25; up = 0x26; right = 0x27; down = 0x28; insert = 0x2D
}
function Get-Vk([string]$k) {
  if ($VK.ContainsKey($k)) { return [uint16]$VK[$k] }
  if ($k -match '^f(\d{1,2})$') { return [uint16](0x6F + [int]$Matches[1]) }
  if ($k.Length -eq 1) {
    $c = [char]::ToUpper($k[0])
    if (($c -ge 'A' -and $c -le 'Z') -or ($c -ge '0' -and $c -le '9')) { return [uint16][int]$c }
  }
  throw "unknown key: $k"
}

function Op-Screenshot($req) {
  Add-Type -AssemblyName System.Drawing
  if ($req.region) { $x = [int]$req.region.x; $y = [int]$req.region.y; $w = [int]$req.region.width; $h = [int]$req.region.height }
  elseif ($req.device) {
    $m = [IBVoiceDesk]::Monitors() | Where-Object { $_.device -eq [string]$req.device } | Select-Object -First 1
    if (-not $m) { throw "monitor $($req.device) is not connected" }
    $x = $m.x; $y = $m.y; $w = $m.width; $h = $m.height
  } else {
    $all = [IBVoiceDesk]::Monitors()
    $x = ($all | Measure-Object -Property x -Minimum).Minimum; $y = ($all | Measure-Object -Property y -Minimum).Minimum
    $w = (($all | ForEach-Object { $_.x + $_.width }) | Measure-Object -Maximum).Maximum - $x
    $h = (($all | ForEach-Object { $_.y + $_.height }) | Measure-Object -Maximum).Maximum - $y
  }
  $bmp = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($x, $y, 0, 0, $bmp.Size)
  $bmp.Save([string]$req.out, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
  return @{ region = @{ x = $x; y = $y; width = $w; height = $h } }
}

function Handle($req) {
  switch ([string]$req.op) {
    "ping"     { return @{ pong = $true } }
    "monitors" {
      $list = @([IBVoiceDesk]::Monitors() | ForEach-Object {
        [ordered]@{ device = $_.device; x = $_.x; y = $_.y; width = $_.width; height = $_.height
          workX = $_.workX; workY = $_.workY; workWidth = $_.workWidth; workHeight = $_.workHeight
          dpi = $_.dpi; scale = [Math]::Round($_.dpi / 96.0, 3); primary = $_.primary } })
      return @{ monitors = $list }
    }
    "windows"  { return @{ windows = @([IBVoiceDesk]::Windows() | ForEach-Object { Win-Json $_ }) } }
    "launch"   { return (Op-Launch $req) }
    "focus"    { $h = Get-Hwnd $req; return @{ focused = [IBVoiceDesk]::Focus($h) } }
    "maximize" { $h = Get-Hwnd $req; [void][IBVoiceDesk]::ShowWindow($h, 3); [void][IBVoiceDesk]::Focus($h); return @{} }
    "minimize" { $h = Get-Hwnd $req; [void][IBVoiceDesk]::ShowWindow($h, 6); return @{} }
    "restore"  { $h = Get-Hwnd $req; [void][IBVoiceDesk]::ShowWindow($h, 9); return @{} }
    "close"    { $h = Get-Hwnd $req; [void][IBVoiceDesk]::PostMessageW($h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero); return @{} }
    "move"     { return (Op-Move $req) }
    "rect"     { $h = Get-Hwnd $req; return @{ window = (Win-Json ([IBVoiceDesk]::Describe($h))) } }
    "click"    { [IBVoiceDesk]::Click([int]$req.x, [int]$req.y, [string]$req.button, [bool]$req.double); return @{} }
    "type"     { if ($req.hwnd) { [void][IBVoiceDesk]::Focus((Get-Hwnd $req)) }; [IBVoiceDesk]::TypeUnicode([string]$req.text); return @{} }
    "key"      {
      if ($req.hwnd) { [void][IBVoiceDesk]::Focus((Get-Hwnd $req)) }
      $mods = [uint16[]]@($req.mods | ForEach-Object { Get-Vk ([string]$_) })
      [IBVoiceDesk]::Chord($mods, (Get-Vk ([string]$req.key))); return @{}
    }
    "scroll"   {
      if ($null -ne $req.x -and $null -ne $req.y) { [void][IBVoiceDesk]::SetCursorPos([int]$req.x, [int]$req.y) }
      [IBVoiceDesk]::Wheel([int]$req.dy, [int]$req.dx); return @{}
    }
    "screenshot" { return (Op-Screenshot $req) }
    default    { throw "unknown op: $($req.op)" }
  }
}

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if (-not $line.Trim()) { continue }
  $id = $null
  try {
    $req = $line | ConvertFrom-Json
    $id = $req.id
    $out = Handle $req
    $out["id"] = $id; $out["ok"] = $true
  } catch {
    $out = @{ id = $id; ok = $false; error = "$($_.Exception.Message)" }
  }
  [Console]::Out.WriteLine(($out | ConvertTo-Json -Depth 6 -Compress))
  [Console]::Out.Flush()
}
