# Resident UI Automation (UIA) perception + action helper for the InfiniBot desktop operator.
# It is the Windows twin of atspi-helper.py and uses the same JSON-lines protocol:
#   {"id":n,"op":"snapshot","hwnd":123,"maxNodes":220} -> {"id":n,"ok":true,"window":{...},"elements":[...],"rev":r}
#   {"id":n,"op":"act","el":"u7","action":"click|focus|set_text|insert_text|select|toggle|expand","text":"..."}
#   {"id":n,"op":"wait_change","sinceRev":r,"timeoutMs":400} -> {"rev":r2,"changed":bool}
# Coordinates are PHYSICAL pixels. The process is per-monitor DPI aware (v2), like desktop-voice.ps1,
# so the bounds agree with the adapter's clicks on mixed-DPI desks.
# The hot path is compiled C# (TreeWalker + CacheRequest), so one snapshot is one cross-process batch.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -ReferencedAssemblies UIAutomationClient, UIAutomationTypes, System.Web.Extensions -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;
using System.Web.Script.Serialization;

public static class IbUia {
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  public static void Dpi() { try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch {} }

  static Dictionary<string, AutomationElement> objs = new Dictionary<string, AutomationElement>();
  static Dictionary<string, string> ids = new Dictionary<string, string>();
  static int next = 1;
  public static int Rev = 0;
  static AutomationElement hooked = null;

  static readonly HashSet<string> Interactive = new HashSet<string> {
    "button","checkbox","radiobutton","menuitem","menu","hyperlink","edit","combobox","listitem",
    "tabitem","treeitem","slider","spinner","splitbutton","dataitem","document","header","headeritem",
    "window","text"
  };

  static string Id(AutomationElement e) {
    string key;
    try { key = string.Join(".", e.GetRuntimeId()); } catch { key = e.GetHashCode().ToString(); }
    string sid;
    if (!ids.TryGetValue(key, out sid)) { sid = "u" + (next++); ids[key] = sid; }
    objs[sid] = e;
    return sid;
  }

  static void Hook(AutomationElement win) {
    if (hooked != null && hooked.Equals(win)) return;
    try { Automation.RemoveAllEventHandlers(); } catch {}
    hooked = win;
    StructureChangedEventHandler s = (o, a) => Interlocked.Increment(ref Rev);
    AutomationPropertyChangedEventHandler p = (o, a) => Interlocked.Increment(ref Rev);
    AutomationEventHandler f = (o, a) => Interlocked.Increment(ref Rev);
    try {
      Automation.AddStructureChangedEventHandler(win, TreeScope.Subtree, s);
      Automation.AddAutomationPropertyChangedEventHandler(win, TreeScope.Subtree, p,
        AutomationElement.NameProperty, ValuePattern.ValueProperty, TogglePattern.ToggleStateProperty,
        ExpandCollapsePattern.ExpandCollapseStateProperty, SelectionItemPattern.IsSelectedProperty,
        AutomationElement.IsEnabledProperty);
      Automation.AddAutomationEventHandler(WindowPattern.WindowOpenedEvent, AutomationElement.RootElement, TreeScope.Subtree, f);
    } catch {}
  }

  static AutomationElement Window(Dictionary<string, object> req) {
    object h;
    if (req.TryGetValue("hwnd", out h) && h != null) {
      long hw = Convert.ToInt64(h);
      if (hw != 0) return AutomationElement.FromHandle(new IntPtr(hw));
    }
    object p;
    if (req.TryGetValue("pid", out p) && p != null) {
      var c = new PropertyCondition(AutomationElement.ProcessIdProperty, Convert.ToInt32(p));
      return AutomationElement.RootElement.FindFirst(TreeScope.Children, c);
    }
    return AutomationElement.FocusedElement;
  }

  public static Dictionary<string, object> Snapshot(Dictionary<string, object> req) {
    var win = Window(req);
    if (win == null) return new Dictionary<string, object> { {"window", null}, {"elements", new object[0]}, {"rev", Rev}, {"truncated", false} };
    Hook(win);
    int max = req.ContainsKey("maxNodes") ? Convert.ToInt32(req["maxNodes"]) : 220;
    var cr = new CacheRequest();
    cr.Add(AutomationElement.NameProperty); cr.Add(AutomationElement.ControlTypeProperty);
    cr.Add(AutomationElement.BoundingRectangleProperty); cr.Add(AutomationElement.IsEnabledProperty);
    cr.Add(AutomationElement.IsOffscreenProperty); cr.Add(AutomationElement.HasKeyboardFocusProperty);
    cr.Add(AutomationElement.IsPasswordProperty); cr.Add(AutomationElement.AutomationIdProperty);
    cr.Add(ValuePattern.Pattern); cr.Add(ValuePattern.ValueProperty);
    cr.Add(TogglePattern.ToggleStateProperty); cr.Add(SelectionItemPattern.IsSelectedProperty);
    cr.Add(ExpandCollapsePattern.ExpandCollapseStateProperty);
    cr.TreeScope = TreeScope.Element | TreeScope.Descendants;
    cr.AutomationElementMode = AutomationElementMode.Full;
    AutomationElement root;
    using (cr.Activate()) { root = win.GetUpdatedCache(cr); }
    var els = new List<object>();
    bool trunc = false;
    var stack = new Stack<AutomationElement>();
    stack.Push(root);
    while (stack.Count > 0) {
      var e = stack.Pop();
      if (els.Count >= max) { trunc = true; break; }
      AutomationElementCollection kids = null;
      try { kids = e.CachedChildren; } catch {}
      if (kids != null) for (int i = kids.Count - 1; i >= 0; i--) stack.Push(kids[i]);
      if (e == root) continue;
      try {
        var ct = e.Cached.ControlType.ProgrammaticName.Replace("ControlType.", "").ToLowerInvariant();
        if (!Interactive.Contains(ct)) continue;
        if (e.Cached.IsOffscreen) continue;
        var r = e.Cached.BoundingRectangle;
        if (r.IsEmpty || r.Width < 2 || r.Height < 2) continue;
        var name = e.Cached.Name ?? "";
        if (ct == "text" && name.Length == 0) continue;
        string st = "";
        if (e.Cached.HasKeyboardFocus) st += "f";
        if (!e.Cached.IsEnabled) st += "d";
        object vp;
        bool editable = ct == "edit" || ct == "document" || ct == "combobox";
        if (editable) st += "e";
        try { var ts = (ToggleState)e.GetCachedPropertyValue(TogglePattern.ToggleStateProperty); if (ts == ToggleState.On) st += "c"; } catch {}
        try { if ((bool)e.GetCachedPropertyValue(SelectionItemPattern.IsSelectedProperty)) st += "s"; } catch {}
        try { var ex = (ExpandCollapseState)e.GetCachedPropertyValue(ExpandCollapsePattern.ExpandCollapseStateProperty); if (ex == ExpandCollapseState.Expanded) st += "x"; } catch {}
        var o = new Dictionary<string, object> {
          {"id", Id(e)}, {"role", ct}, {"name", name.Length > 80 ? name.Substring(0, 80) : name},
          {"x", (int)r.X}, {"y", (int)r.Y}, {"w", (int)r.Width}, {"h", (int)r.Height}, {"st", st}
        };
        bool pw = false;
        try { pw = e.Cached.IsPassword; } catch {}
        if (pw) o["secret"] = true;
        else if (editable && e.TryGetCachedPattern(ValuePattern.Pattern, out vp)) {
          try { var v = (string)e.GetCachedPropertyValue(ValuePattern.ValueProperty); if (!string.IsNullOrEmpty(v)) o["value"] = v.Length > 120 ? v.Substring(0, 120) : v; } catch {}
        }
        els.Add(o);
      } catch {}
    }
    var wr = root.Cached.BoundingRectangle;
    return new Dictionary<string, object> {
      {"window", new Dictionary<string, object> { {"wid", Id(win)}, {"name", root.Cached.Name ?? ""}, {"pid", win.Current.ProcessId},
        {"rect", new int[] { (int)wr.X, (int)wr.Y, (int)wr.Width, (int)wr.Height }} }},
      {"elements", els}, {"rev", Rev}, {"truncated", trunc}
    };
  }

  public static Dictionary<string, object> Act(Dictionary<string, object> req) {
    var sid = Convert.ToString(req["el"]);
    AutomationElement e;
    if (!objs.TryGetValue(sid, out e)) throw new Exception("unknown element id " + sid);
    var action = req.ContainsKey("action") ? Convert.ToString(req["action"]) : "click";
    object pat;
    if (action == "set_text" || action == "insert_text") {
      if (e.Current.IsPassword) throw new Exception("refusing to type into a password field");
      var text = req.ContainsKey("text") ? Convert.ToString(req["text"]) : "";
      if (e.TryGetCurrentPattern(ValuePattern.Pattern, out pat)) {
        var vp = (ValuePattern)pat;
        var cur = action == "insert_text" ? (vp.Current.Value ?? "") : "";
        vp.SetValue(cur + text);
        return new Dictionary<string, object> { {"done", true}, {"via", "uia:value"} };
      }
      e.SetFocus();
      return new Dictionary<string, object> { {"done", false}, {"via", "uia:focus-only"} };
    }
    if (action == "focus") { e.SetFocus(); return new Dictionary<string, object> { {"done", true}, {"via", "uia:focus"} }; }
    if ((action == "toggle") && e.TryGetCurrentPattern(TogglePattern.Pattern, out pat)) { ((TogglePattern)pat).Toggle(); return R("uia:toggle"); }
    if ((action == "expand") && e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pat)) { ((ExpandCollapsePattern)pat).Expand(); return R("uia:expand"); }
    if ((action == "select") && e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pat)) { ((SelectionItemPattern)pat).Select(); return R("uia:select"); }
    if (e.TryGetCurrentPattern(InvokePattern.Pattern, out pat)) { ((InvokePattern)pat).Invoke(); return R("uia:invoke"); }
    if (e.TryGetCurrentPattern(TogglePattern.Pattern, out pat)) { ((TogglePattern)pat).Toggle(); return R("uia:toggle"); }
    if (e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pat)) { ((SelectionItemPattern)pat).Select(); return R("uia:select"); }
    if (e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pat)) { ((ExpandCollapsePattern)pat).Expand(); return R("uia:expand"); }
    throw new Exception("element has no UIA action pattern; use a pointer click at its bounds");
  }
  static Dictionary<string, object> R(string via) { return new Dictionary<string, object> { {"done", true}, {"via", via} }; }
}
'@
[IbUia]::Dpi()
$json = New-Object System.Web.Script.Serialization.JavaScriptSerializer
$json.MaxJsonLength = 16777216
function Out-Line($o) { [Console]::Out.WriteLine($json.Serialize($o)); [Console]::Out.Flush() }
Out-Line @{ id = 0; ok = $true; ready = $true; pid = $PID }
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if (-not $line.Trim()) { continue }
  $req = $null
  try { $req = $json.DeserializeObject($line) } catch { continue }
  $rid = $req['id']
  try {
    switch ($req['op']) {
      'ping' { $res = @{ pid = $PID } }
      'snapshot' { $res = [IbUia]::Snapshot($req) }
      'act' { $res = [IbUia]::Act($req) }
      'rev' { $res = @{ rev = [IbUia]::Rev } }
      'wait_change' {
        $since = [int]$req['sinceRev']; $deadline = [DateTime]::UtcNow.AddMilliseconds([int]$req['timeoutMs'])
        while ([IbUia]::Rev -le $since -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 10 }
        $res = @{ rev = [IbUia]::Rev; changed = ([IbUia]::Rev -gt $since) }
      }
      default { throw "unknown op $($req['op'])" }
    }
    $out = @{ id = $rid; ok = $true }
    foreach ($k in $res.Keys) { $out[$k] = $res[$k] }
    Out-Line $out
  } catch {
    Out-Line @{ id = $rid; ok = $false; error = $_.Exception.Message }
  }
}
