# Federation replica sync — bootstrap for a Windows satellite whose installed
# desktop gateway predates in-process replica sync (read-only Program Files).
# Run on the satellite (e.g. via master: federation.node.invoke exec.run with
# powershell -EncodedCommand). It fetches dist/replica-agent.cjs from the
# master with the satellite's own device credential, writes run.cmd, and
# registers a hidden scheduled task that syncs every 2 minutes.
# First run with snapshot:  wscript //B "%USERPROFILE%\.infinibot\replica-agent\run-hidden.vbs" --snapshot
$ErrorActionPreference = 'Stop'
$st = "$env:USERPROFILE\.infinibot"
$app = 'C:\Program Files\InfiniBot\resources\app'
$exe = 'C:\Program Files\InfiniBot\InfiniBot.exe'
$dir = "$st\replica-agent"
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$fetch = @'
const fs = require("fs"), path = require("path");
const st = process.argv[2], out = process.argv[3];
const cred = JSON.parse(fs.readFileSync(path.join(st, "federation", "satellite-credential.json"), "utf8"));
const u = new URL(cred.masterUrl); u.protocol = u.protocol === "wss:" ? "https:" : "http:"; u.pathname = "/federation/replica/agent.cjs";
fetch(u, { headers: { "X-Infinibot-Satellite-Token": Buffer.from(JSON.stringify(cred.token)).toString("base64") } })
  .then(async (r) => { if (!r.ok) throw new Error("HTTP " + r.status); const b = Buffer.from(await r.arrayBuffer()); fs.writeFileSync(out + ".tmp", b); fs.renameSync(out + ".tmp", out); console.log("agent bytes", b.length); })
  .catch((e) => { console.error("fetch failed:", e.message); process.exit(1); });
'@
Set-Content -Path "$dir\fetch-agent.js" -Value $fetch -Encoding UTF8
$env:ELECTRON_RUN_AS_NODE = '1'
& $exe "$dir\fetch-agent.js" $st "$dir\replica-agent.cjs"
# Runner used by the scheduled task and by master triggers.
$cmd = "@echo off`r`nset ELECTRON_RUN_AS_NODE=1`r`n`"$exe`" `"$dir\fetch-agent.js`" `"$st`" `"$dir\replica-agent.cjs`" >nul 2>&1`r`n`"$exe`" `"$dir\replica-agent.cjs`" --app `"$app`" %* >> `"$st\replica\agent.out`" 2>&1`r`n"
New-Item -ItemType Directory -Force -Path "$st\replica" | Out-Null
Set-Content -Path "$dir\run.cmd" -Value $cmd -Encoding ASCII
"bootstrap ok"
# Hidden launcher (no console flash) + scheduled task every 2 minutes, survives reboots.
$vbs = "Dim a: a = """"`r`nFor Each x In WScript.Arguments: a = a & "" "" & x: Next`r`nCreateObject(""WScript.Shell"").Run """""""" & ""$dir\run.cmd"" & """""""" & a, 0, False`r`n"
Set-Content -Path "$dir\run-hidden.vbs" -Value $vbs -Encoding ASCII
schtasks /Create /TN "InfiniBot Replica Sync" /SC MINUTE /MO 2 /TR "wscript.exe //B `"$dir\run-hidden.vbs`"" /F | Out-Null
"task: " + (schtasks /Query /TN "InfiniBot Replica Sync" /FO LIST | Select-String 'Status|Next Run' | % { $_.Line.Trim() }) -join '; '
