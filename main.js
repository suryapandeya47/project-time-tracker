// Copyright © 2026 Surya P Pandeya. All rights reserved.
const { app, BrowserWindow, ipcMain, screen, dialog, shell, powerMonitor } = require("electron");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const core = require("./report-core");
const { createStorage } = require("./storage");

// Test / portable hooks: run against a separate profile and default-folder location
// without touching the real ones.
if (process.env.TIME_TRACKER_USER_DATA) app.setPath("userData", path.resolve(process.env.TIME_TRACKER_USER_DATA));
if (process.env.TIME_TRACKER_DOCUMENTS) app.setPath("documents", path.resolve(process.env.TIME_TRACKER_DOCUMENTS));

const W = 190, H = 290;
const ICON = path.join(__dirname, "icon.ico");
const COPYRIGHT = require("./package.json").copyright || "Copyright © 2026 Surya P Pandeya. All rights reserved.";
// Your own default charge codes / project titles: defaults.local.json next to the app files
// (kept out of git; bundled by the builds). Without it the built-in examples are used.
try { core.setDefaults(JSON.parse(fs.readFileSync(path.join(__dirname, "defaults.local.json"), "utf8"))); } catch {}
const SAVE_DEBOUNCE_MS = 500;
const HEARTBEAT_MS = 60 * 1000;
const STALE_TIMER_MS = 5 * 60 * 1000;      // a running timer unseen for longer than this asks what to do
const FOLDER_RETRY_MS = 30 * 1000;
const CSV_RETRY_MS = [2000, 5000, 10000, 30000];

const stateFile = () => path.join(app.getPath("userData"), "widget-position.json");
const tbStateFile = () => path.join(app.getPath("userData"), "taskbar-position.json");
let widget = null, tracker = null, store = null;
// Two widget styles (setting "widgetMode" in config.json, switched from the tracker):
//  "taskbar" (v2 default): a START/STOP bar sitting on the Windows taskbar; the code list
//            pops upward above it when stopped. The window grows up from the taskbar.
//  "round":  the original floating round button with the list below it.
const MODES = ["taskbar", "round"];
const TB_W = 240;                         // taskbar bar width (DIP): fits ■ STOP 00:00:00
// Taskbar window: one fixed height (bar + room for the hover label, list or prompt above it).
// It never resizes (resizing under the mouse made the bar flicker on hover); the empty,
// transparent part lets clicks through to the windows underneath (setIgnoreMouseEvents).
// The room also has to fit the open code dropdown (up to ~20 rows), which can't extend past the window.
const TB_ROOM = 640;
let mode = "taskbar", switching = false, topTimer = null, tbBar = 48;
// Current window size. Round: full (H) with the panel, or just the button while running.
// Taskbar: just the bar, or bar + list. Keeps empty space from blocking clicks underneath.
let curW = W, curH = H;
const getMode = () => { const m = store && store.readConfig().widgetMode; return MODES.includes(m) ? m : "taskbar"; };

// =====================================================================
// Window management
// =====================================================================
/** Where the taskbar is on a display: { y, height } of the strip along the bottom. */
function taskbarRect(display){
  const b = display.bounds, wa = display.workArea;
  const bottom = b.y + b.height, waBottom = wa.y + wa.height;
  if (waBottom < bottom) return { y: waBottom, height: bottom - waBottom };
  // auto-hide taskbar (or one docked elsewhere): sit on the bottom edge at the usual height
  return { y: bottom - 48, height: 48 };
}
/** Taskbar mode: x on the display (clamped), bottom-anchored on its taskbar. */
function tbBounds(x, h, display){
  const d = display || screen.getDisplayNearestPoint({ x: x + TB_W / 2, y: 0 });
  const b = d.bounds, tb = taskbarRect(d);
  const cx = Math.max(b.x, Math.min(Math.round(x), b.x + b.width - TB_W));
  return { x: cx, y: tb.y + tb.height - h, width: TB_W, height: h };
}
function loadTbX(){
  try {
    const p = JSON.parse(fs.readFileSync(tbStateFile(), "utf8"));
    if (screen.getAllDisplays().some(d => p.x >= d.bounds.x - 50 && p.x < d.bounds.x + d.bounds.width - 50)) return p.x;
  } catch {}
  // default: the empty stretch of taskbar just left of the system tray
  const b = screen.getPrimaryDisplay().bounds;
  return b.x + b.width - TB_W - 330;
}
function loadPos(){
  try {
    const p = JSON.parse(fs.readFileSync(stateFile(), "utf8"));
    // only reuse it if it is still on a connected screen
    const onScreen = screen.getAllDisplays().some(d => {
      const b = d.workArea;
      return p.x >= b.x - 50 && p.y >= b.y - 50 && p.x < b.x + b.width - 50 && p.y < b.y + b.height - 50;
    });
    if (onScreen) return p;
  } catch {}
  const wa = screen.getPrimaryDisplay().workArea;
  return { x: wa.x + wa.width - W - 24, y: wa.y + wa.height - H - 24 };
}
function savePos(){
  if (!widget || widget.isDestroyed()) return;
  const [x, y] = widget.getPosition();
  try {
    if (mode === "taskbar") fs.writeFileSync(tbStateFile(), JSON.stringify({ x: tbWantX ?? x }));   // the spot the user chose
    else fs.writeFileSync(stateFile(), JSON.stringify({ x, y }));
  } catch {}
}

function createWidget(){
  mode = getMode();
  let bounds;
  if (mode === "taskbar"){
    const x = loadTbX();
    const d = screen.getDisplayNearestPoint({ x: x + TB_W / 2, y: 0 });
    tbBar = taskbarRect(d).height;
    curW = TB_W; curH = tbBar + Math.min(TB_ROOM, d.workArea.height - 40);   // fits small screens too
    bounds = tbBounds(x, curH, d);
  } else {
    const pos = loadPos();
    curW = W; curH = H;
    bounds = { x: pos.x, y: pos.y, width: W, height: H };
  }
  widget = new BrowserWindow({
    ...bounds,
    minWidth: curW, maxWidth: curW, minHeight: 30, maxHeight: mode === "taskbar" ? curH : H,
    frame: false, transparent: true, resizable: false, maximizable: false, minimizable: mode !== "taskbar",
    fullscreenable: false, skipTaskbar: mode === "taskbar", hasShadow: false,
    alwaysOnTop: true, title: "Time Tracker", icon: ICON,
    webPreferences: { preload: path.join(__dirname, "preload.js") },
  });
  // stay above normal windows, full-screen apps and (taskbar mode) the taskbar itself
  widget.setAlwaysOnTop(true, "screen-saver");
  widget.setVisibleOnAllWorkspaces(true);
  widget.loadFile("widget.html", { query: { mode, bar: String(tbBar) } });
  // Both styles: clicks on the transparent parts of the window pass through to the apps
  // underneath, until the page says the mouse is over something drawn (button, list, dot...).
  widget.setIgnoreMouseEvents(true, { forward: true });
  ignoring = true; hotShapes = []; cursorInside = false;   // the new page reports its shapes once loaded
  // With display scaling (125%, 175%...) Windows rounds the size on every move,
  // so the frameless window slowly grows. Snap it back to its size (and, on the taskbar, its row).
  const keepSize = () => {
    if (!widget || widget.isDestroyed()) return;
    const b = widget.getBounds();
    const want = mode === "taskbar" ? tbBounds(b.x, curH) : { x: b.x, y: b.y, width: curW, height: curH };
    if (b.width !== want.width || b.height !== want.height || b.y !== want.y || b.x !== want.x) widget.setBounds(want);
  };
  widget.on("move", keepSize);
  widget.on("resize", keepSize);
  widget.on("moved", () => { keepSize(); savePos(); });
  widget.webContents.once("did-finish-load", keepSize);   // the size Windows gave the new window can be off at 125–175 %
  widget.on("close", flush);
  widget.on("closed", () => { widget = null; clearInterval(topTimer); topTimer = null; clearInterval(avoidTimer); avoidTimer = null; if (!switching) app.quit(); });
  // Some apps steal topmost when focused; re-assert it.
  widget.on("blur", () => {
    if (!widget || widget.isDestroyed()) return;
    widget.setAlwaysOnTop(true, "screen-saver");
    if (mode === "taskbar") widget.webContents.send("widget-blur");   // close the popped-up list
  });
  // Clicking the taskbar raises it above other topmost windows: keep the bar in front of it.
  clearInterval(topTimer);
  if (mode === "taskbar") topTimer = setInterval(() => {
    if (widget && !widget.isDestroyed() && widget.isVisible()){ widget.setAlwaysOnTop(true, "screen-saver"); widget.moveTop(); }
  }, 500);   // also catches the taskbar being raised from the keyboard (Windows key, Alt+Tab)
  // stay off the taskbar's icons: now, and whenever they change
  clearInterval(avoidTimer); avoidTimer = null;
  if (mode === "taskbar"){
    tbWantX = bounds.x;
    setTimeout(avoidIcons, 800);
    avoidTimer = setInterval(avoidIcons, AVOID_MS);
  } else stopScanner();
}

/** Switch widget style; the data and running timer are unaffected. */
function setMode(m){
  if (!MODES.includes(m)) return { ok: false, error: "Unknown widget style" };
  store.writeConfig({ ...store.readConfig(), widgetMode: m });
  if (m === mode && widget) return { ok: true, mode };
  stopDrag();
  if (widget && !widget.isDestroyed()){ switching = true; widget.destroy(); switching = false; }
  createWidget();
  store.log(`widget style: ${m}`);
  return { ok: true, mode };
}

// =====================================================================
// Keep the taskbar bar off the taskbar's own icons (Start, search, apps, tray, clock).
// A long-lived, hidden PowerShell process reads the taskbar buttons' positions through
// UI Automation on request. The bar goes to the free gap nearest to where it was put:
// after a drag, and every few seconds (opening apps makes the icon group grow).
// =====================================================================
const { spawn } = require("child_process");
const AVOID_MS = 8000, ICON_GAP = 6;
let tbWantX = null;                       // where the user put the bar (it returns there once free)
let scanner = null, scanWaiters = [], avoidTimer = null;
const SCAN_PS = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type 'using System;using System.Runtime.InteropServices;public static class D{[DllImport("user32.dll")]public static extern bool SetProcessDpiAwarenessContext(IntPtr v);}'
[D]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null
$A = [Windows.Automation.AutomationElement]
$bars = New-Object Windows.Automation.OrCondition((New-Object Windows.Automation.PropertyCondition($A::ClassNameProperty, 'Shell_TrayWnd')), (New-Object Windows.Automation.PropertyCondition($A::ClassNameProperty, 'Shell_SecondaryTrayWnd')))
$btn = New-Object Windows.Automation.PropertyCondition($A::ControlTypeProperty, [Windows.Automation.ControlType]::Button)
while (($line = [Console]::In.ReadLine()) -ne $null) {
  $out = New-Object Collections.Generic.List[string]
  try {
    foreach ($tb in $A::RootElement.FindAll([Windows.Automation.TreeScope]::Children, $bars)) {
      $t = $tb.Current.BoundingRectangle
      foreach ($e in $tb.FindAll([Windows.Automation.TreeScope]::Descendants, $btn)) {
        $c = $e.Current; $b = $c.BoundingRectangle
        if ($b.IsEmpty -or $c.IsOffscreen -or $b.Width -gt $t.Width * 0.4) { continue }
        $out.Add('[' + [int]$b.X + ',' + [int]$b.Y + ',' + [int]$b.Width + ',' + [int]$b.Height + ']')
      }
    }
  } catch {}
  [Console]::Out.WriteLine('[' + ($out -join ',') + ']'); [Console]::Out.Flush()
}`;
function startScanner(){
  if (scanner || process.platform !== "win32") return;
  try {
    scanner = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
      "-EncodedCommand", Buffer.from(SCAN_PS, "utf16le").toString("base64")], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  } catch (e) { store.log(`taskbar icon scan unavailable: ${e.message}`); scanner = null; return; }
  let buf = "";
  scanner.stdout.on("data", d => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0){
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      const w = scanWaiters.shift();
      if (w){ clearTimeout(w.t); try { w.resolve(JSON.parse(line)); } catch { w.resolve(null); } }
    }
  });
  const gone = () => { scanner = null; for (const w of scanWaiters.splice(0)){ clearTimeout(w.t); w.resolve(null); } };
  scanner.on("exit", gone); scanner.on("error", gone);
}
function stopScanner(){ if (scanner){ try { scanner.kill(); } catch {} scanner = null; } }
/** Taskbar buttons as DIP rects, or null if they can't be read. */
function scanIcons(){
  startScanner();
  if (!scanner) return Promise.resolve(null);
  return new Promise(resolve => {
    const w = { resolve, t: setTimeout(() => { scanWaiters = scanWaiters.filter(x => x !== w); resolve(null); }, 5000) };
    scanWaiters.push(w);
    try { scanner.stdin.write("scan\n"); } catch { resolve(null); }
  }).then(list => list && list.map(([x, y, width, height]) => screen.screenToDipRect(null, { x, y, width, height })));
}
/** x for the bar on display d nearest to `want` that covers no icon, or null if no gap is wide enough. */
function freeSpot(want, d, icons){
  const b = d.bounds, tb = taskbarRect(d);
  const occ = icons.filter(r => { const cy = r.y + r.height / 2; return cy >= tb.y - 2 && cy <= tb.y + tb.height + 2 && r.x < b.x + b.width && r.x + r.width > b.x; })
    .map(r => [r.x - ICON_GAP, r.x + r.width + ICON_GAP]).sort((p, q) => p[0] - q[0]);
  const gaps = []; let at = b.x;
  for (const [s, e] of occ){ if (s > at) gaps.push([at, s]); at = Math.max(at, e); }
  if (at < b.x + b.width) gaps.push([at, b.x + b.width]);
  let best = null;
  for (const [s, e] of gaps){
    if (e - s < TB_W) continue;
    const x = Math.min(Math.max(want, s), e - TB_W), dist = Math.abs(x - want);
    if (!best || dist < best.dist) best = { x, dist };
  }
  return best ? Math.round(best.x) : null;
}
let avoiding = false;
/** Move the bar to the free spot nearest to where the user put it. */
async function avoidIcons(){
  if (avoiding || mode !== "taskbar" || dragging || !widget || widget.isDestroyed()) return;
  avoiding = true;
  try {
    const icons = await scanIcons();
    if (!icons || mode !== "taskbar" || dragging || !widget || widget.isDestroyed()) return;
    const b = widget.getBounds();
    const want = tbWantX ?? b.x;
    const d = screen.getDisplayNearestPoint({ x: want + TB_W / 2, y: b.y + b.height - 1 });
    const x = freeSpot(want, d, icons);
    if (x !== null && Math.abs(x - b.x) > 1) widget.setBounds(tbBounds(x, curH, d));
  } finally { avoiding = false; }
}

// Taskbar size / resolution / monitor changes: put the bar back on the taskbar.
function onDisplaysChanged(){
  if (!widget || widget.isDestroyed() || mode !== "taskbar") return;
  const b = widget.getBounds();
  const d = screen.getDisplayNearestPoint({ x: b.x + TB_W / 2, y: b.y + b.height - 1 });
  const bar = taskbarRect(d).height;
  if (bar !== tbBar){ switching = true; widget.destroy(); switching = false; createWidget(); return; }   // new bar height: rebuild
  widget.setBounds(tbBounds(b.x, curH, d));
}

function openTracker(showAbout){
  const about = () => tracker.webContents.send("show-about");
  if (tracker){ tracker.show(); tracker.focus(); if (showAbout === true) about(); return; }
  tracker = new BrowserWindow({
    width: 1200, height: 850, title: "Project Time Tracker", autoHideMenuBar: true, icon: ICON,
    webPreferences: { preload: path.join(__dirname, "preload.js") },
  });
  tracker.loadFile("index.html");
  if (showAbout === true) tracker.webContents.once("did-finish-load", about);
  tracker.on("close", flush);                      // never lose edits made in the tracker
  tracker.on("closed", () => { tracker = null; });
}

/** Splash at launch: name, version and copyright for ~2 s. Doesn't take focus; click to close. */
function showSplash(){
  const W_S = 380, H_S = 210, wa = screen.getPrimaryDisplay().workArea;
  const s = new BrowserWindow({
    x: Math.round(wa.x + (wa.width - W_S) / 2), y: Math.round(wa.y + (wa.height - H_S) / 2), width: W_S, height: H_S,
    frame: false, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
    skipTaskbar: true, alwaysOnTop: true, focusable: false, show: false, backgroundColor: "#171b21",
    title: "Project Time Tracker", icon: ICON,
  });
  s.loadFile("splash.html", { query: { v: app.getVersion(), c: COPYRIGHT } });
  s.once("ready-to-show", () => { if (!s.isDestroyed()) s.showInactive(); });
  setTimeout(() => { if (!s.isDestroyed()) s.close(); }, 2200);
  return s;
}
const parentWin = () => (tracker && !tracker.isDestroyed() ? tracker : widget) || undefined;

function broadcast(channel, payload, except){
  for (const w of BrowserWindow.getAllWindows())
    if (!w.isDestroyed() && w.webContents !== except) w.webContents.send(channel, payload);
}

// =====================================================================
// Data: the file on disk is the source of truth; this is its in-memory copy
// =====================================================================
const S = {
  folder: null, folderOk: false, folderError: null,
  state: null,          // { projects, codes, titles, entries, loose }
  savedAt: 0,           // version of S.state
  diskSavedAt: null,    // savedAt of what is on disk (our base for detecting outside edits)
  dirty: false,         // S.state not yet on disk
  holdWrites: false,    // a "which version?" question is open
  lastSavedAt: null, lastError: null, csvOk: true, csvLocked: false,
  notice: "", source: "", recover: null,
};

function info(){
  return {
    folder: S.folder, folderOk: S.folderOk, folderError: S.folderError,
    lastSavedAt: S.lastSavedAt, lastError: S.lastError, csvOk: S.csvOk, csvLocked: S.csvLocked,
    saving: S.dirty, notice: S.notice, source: S.source, userData: app.getPath("userData"),
  };
}
const pushStatus = () => broadcast("storage-status", info());

/** A window sent new state (or main changed it). Validate, keep, sync other windows, save soon. */
function accept(state, sender){
  if (!S.state) return { ok: false, error: "Data is not loaded yet" };
  const bad = core.validateState(state);
  if (bad){ store.log(`rejected save: ${bad}`); return { ok: false, error: `Rejected invalid data: ${bad}` }; }
  S.state = { projects: state.projects, codes: state.codes, titles: core.withTitles(state), entries: state.entries, loose: state.loose ?? null };
  S.savedAt = Math.max(Date.now(), S.savedAt + 1);
  S.dirty = true;
  broadcast("data-changed", { state: S.state, savedAt: S.savedAt }, sender);
  if (S.recover){                              // the stale timer was stopped some other way
    const t = core.runningTimer(S.state);
    if (!t || t.start !== S.recover.start){ S.recover = null; broadcast("recover-prompt", null); }
  }
  updateHeartbeat();
  scheduleFlush();
  return { ok: true, savedAt: S.savedAt };
}

/** Replace in-memory state with a version read from disk. */
function adopt(state, savedAt, why){
  S.state = state;
  S.savedAt = savedAt || Date.now();
  S.diskSavedAt = savedAt;
  S.dirty = false;
  store.log(`loaded data (${why}): ${state.projects.length} projects, ${state.entries.length} entries`);
  broadcast("data-changed", { state: S.state, savedAt: S.savedAt, reason: why });
  if (S.folderOk) applyCsv(store.writeCsvs(S.folder, S.state));   // CSVs must match the JSON
  updateHeartbeat();
  pushStatus();
}

// ---------- writing ----------
let flushTimer = null, retryTimer = null, csvTimer = null, csvAttempt = 0, folderTimer = null;

function scheduleFlush(){
  clearTimeout(flushTimer);
  flushTimer = setTimeout(flush, SAVE_DEBOUNCE_MS);
  pushStatus();
}

/** Write pending changes now (synchronous, so it is safe in quit / close handlers). */
function flush(){
  clearTimeout(flushTimer); flushTimer = null;
  if (!store || !S.dirty || !S.state || S.holdWrites) return;
  if (!S.folderOk){
    const c = store.checkFolder(S.folder);
    if (!c.ok){ setFolderDown(c.error); return; }
    onFolderBack(); return;
  }
  try {
    const r = store.writeAll(S.folder, S.state, S.savedAt);
    S.diskSavedAt = S.savedAt; S.dirty = false; S.lastSavedAt = Date.now();
    if (S.lastError && !S.lastError.startsWith("CSV")) S.lastError = null;
    clearTimeout(retryTimer); retryTimer = null;
    applyCsv(r);
  } catch (e) {
    S.lastError = e.message;
    store.log(`save failed: ${e.message}`);
    const c = store.checkFolder(S.folder);
    if (!c.ok) setFolderDown(c.error);
    else if (!retryTimer) retryTimer = setTimeout(() => { retryTimer = null; flush(); }, FOLDER_RETRY_MS);
  }
  pushStatus();
}

/** CSV result: a locked CSV never fails the save; retry with backoff (then every 30 s). */
function applyCsv(r){
  if (r.csvOk){
    S.csvOk = true; S.csvLocked = false; csvAttempt = 0;
    clearTimeout(csvTimer); csvTimer = null;
    if (S.lastError && S.lastError.startsWith("CSV")) S.lastError = null;
    return;
  }
  S.csvOk = false; S.csvLocked = r.csvLocked;
  S.lastError = r.csvLocked ? null : `CSV: ${r.csvError}`;
  if (csvAttempt === 0) store.log(`CSV not written: ${r.csvError}`);
  clearTimeout(csvTimer);
  csvTimer = setTimeout(retryCsv, CSV_RETRY_MS[Math.min(csvAttempt, CSV_RETRY_MS.length - 1)]);
  csvAttempt++;
}
function retryCsv(){
  csvTimer = null;
  if (S.dirty){ flush(); return; }                  // the next save writes the CSVs too
  if (!S.folderOk || !S.state) return;
  applyCsv(store.writeCsvs(S.folder, S.state));
  pushStatus();
}

// ---------- folder availability ----------
function setFolderDown(error){
  if (S.folderOk || S.folderError !== error) store.log(`data folder unavailable: ${S.folder} (${error})`);
  S.folderOk = false; S.folderError = error;
  stopWatch();
  if (!folderTimer) folderTimer = setInterval(() => {
    const c = store.checkFolder(S.folder);
    if (c.ok) onFolderBack();
  }, FOLDER_RETRY_MS);
  pushStatus();
}

/** Folder reachable again: write what we have, unless the file changed meanwhile (then ask). */
function onFolderBack(){
  clearInterval(folderTimer); folderTimer = null;
  S.folderOk = true; S.folderError = null;
  store.log(`data folder available: ${S.folder}`);
  startWatch();
  const r = store.readDataFile(S.folder);
  if (r.status === "ok" && r.savedAt !== S.diskSavedAt){
    if (S.dirty) askWhichVersion("The data folder is available again, but the file there was changed while it was unavailable.");
    else adopt(r.state, r.savedAt, "data folder back");
    return;
  }
  if (r.status === "corrupt"){ store.load(S.folder); S.dirty = true; }   // keeps the damaged copy
  if (S.dirty) flush(); else pushStatus();
}

// ---------- outside edits to the data file ----------
let unwatch = () => {}, watchTimer = null;
function startWatch(){
  stopWatch();
  unwatch = store.watch(S.folder, () => { clearTimeout(watchTimer); watchTimer = setTimeout(checkExternal, 400); });
}
function stopWatch(){ unwatch(); unwatch = () => {}; clearTimeout(watchTimer); }

function checkExternal(){
  if (!S.folderOk || S.holdWrites || !S.state) return;
  const r = store.readDataFile(S.folder);
  if (r.status === "missing"){
    const c = store.checkFolder(S.folder);
    if (!c.ok){ setFolderDown(c.error); return; }
    store.log("data file was deleted; recreating it");
    S.dirty = true; flush(); return;
  }
  if (r.status === "corrupt"){
    const l = store.load(S.folder);               // renames the damaged file
    store.log("data file was replaced with an unreadable file; rewriting from memory");
    dialog.showMessageBox(parentWin(), { type: "warning", message: "The data file was changed outside the app and can't be read.",
      detail: `It was kept as ${l.corruptKeptAs || "a .corrupt copy"} in ${S.folder}. The app's current data has been saved again.` });
    S.dirty = true; flush(); return;
  }
  if (r.status === "ok" && r.savedAt !== S.diskSavedAt){
    if (S.dirty) askWhichVersion("The data file was changed outside the app while you had unsaved changes.");
    else adopt(r.state, r.savedAt, "changed outside the app");
    return;
  }
  // a CSV was deleted: recreate it
  if (!store.exists(S.folder, store.FILES.entries) || !store.exists(S.folder, store.FILES.summary)){
    applyCsv(store.writeCsvs(S.folder, S.state)); pushStatus();
  }
}

async function askWhichVersion(message){
  if (S.holdWrites) return;
  S.holdWrites = true;
  try {
    const { response } = await dialog.showMessageBox(parentWin(), {
      type: "question", buttons: ["Keep the app's version", "Use the file's version"], defaultId: 0, cancelId: 0,
      message, detail: `Folder: ${S.folder}\n\nKeep the app's version: the file is overwritten (its current content is kept in backups/time-tracker-data.prev.json).\nUse the file's version: the app's unsaved changes are discarded.`,
    });
    S.holdWrites = false;
    if (response === 1){
      const r = store.readDataFile(S.folder);
      if (r.status === "ok"){ adopt(r.state, r.savedAt, "chosen file version"); return; }
    }
    S.dirty = true; flush();
  } finally { S.holdWrites = false; }
}

// =====================================================================
// Startup: folder, data source, migration
// =====================================================================
async function setupFolder(){
  const cfg = store.readConfig();
  if (cfg.dataFolder){ S.folder = cfg.dataFolder; return; }
  const def = store.defaultFolder;
  try { fs.mkdirSync(def, { recursive: true }); } catch {}
  const r = await dialog.showOpenDialog({
    title: "Choose where to save your time tracker data", defaultPath: def, buttonLabel: "Use this folder",
    properties: ["openDirectory", "createDirectory"],
  });
  if (r.canceled || !r.filePaths[0]){
    S.folder = def;
    S.notice = `No folder was chosen, so your data is saved in ${def}. You can change this in the tracker window.`;
  } else S.folder = r.filePaths[0];
  store.writeConfig({ ...cfg, dataFolder: S.folder });
  store.log(`data folder set to ${S.folder}${r.canceled ? " (default; picker cancelled)" : ""}`);
}

let resolving = null;
const ensureResolved = mirror => (resolving ||= resolveState(mirror));

/**
 * Pick the data source, in this order:
 *  1. time-tracker-data.json in the folder (with backup recovery if it is damaged)
 *  2. the renderer's localStorage copy (first run after the update = migration)
 *  3. defaults (the seeded charge codes in report-core.js)
 */
async function resolveState(mirror){
  const mirrorSavedAt = mirror && Number.isFinite(mirror.savedAt) ? mirror.savedAt : null;
  const mirrorOk = !!mirror && !core.validateState(mirror);
  const fromMirror = () => ({ projects: mirror.projects, codes: mirror.codes, titles: core.withTitles(mirror), entries: mirror.entries, loose: mirror.loose ?? null });
  let state, savedAt = null, source, dirty = false, notify = null;

  const c = store.checkFolder(S.folder);
  S.folderOk = c.ok; S.folderError = c.ok ? null : c.error;
  const r = c.ok ? store.load(S.folder) : { status: "folder-unavailable" };

  if (r.status === "ok"){
    state = r.state; savedAt = r.savedAt; source = r.source;
    if (r.recovered){
      dirty = true;
      S.notice = `Data restored from ${r.source}; the damaged file was kept as ${r.corruptKeptAs}.`;
      notify = { type: "warning", message: "Your data file was damaged, so it was restored from a backup.",
        detail: `Restored from: ${r.source}\nDamaged copy kept as: ${r.corruptKeptAs}\nFolder: ${S.folder}` };
    }
  } else if (r.status === "missing"){
    dirty = true;
    if (mirrorOk){
      state = fromMirror();
      const cfg = store.readConfig();
      source = cfg.migratedAt ? "localStorage copy (data file was missing)" : "localStorage (migrated)";
      if (!cfg.migratedAt) store.writeConfig({ ...cfg, migratedAt: new Date().toISOString(), migratedFrom: "localStorage timeTracker.v2" });
    } else { state = core.emptyState(); source = "defaults"; }
  } else if (r.status === "unrecoverable"){
    dirty = true;
    if (mirrorOk){
      state = fromMirror(); source = "localStorage copy (data file damaged, no readable backup)";
      S.notice = `Data restored from the app's local copy; the damaged file was kept as ${r.corruptKeptAs}.`;
      notify = { type: "warning", message: "Your data file was damaged and no backup could be read, so it was restored from the app's local copy.",
        detail: `Damaged copy kept as: ${r.corruptKeptAs}\nFolder: ${S.folder}` };
    } else {
      const { response } = await dialog.showMessageBox({
        type: "error", buttons: ["Start with empty data", "Quit"], defaultId: 1, cancelId: 1,
        message: "Your data file is damaged and no backup could be read.",
        detail: `The damaged file was kept as ${r.corruptKeptAs} in ${S.folder}.\n\nStart with empty data (the damaged copy stays in the folder), or quit and repair the file.`,
      });
      if (response === 1){ app.quit(); return new Promise(() => {}); }
      state = core.emptyState(); source = "defaults (after damaged file)";
    }
  } else {
    // folder unavailable (or unreadable): work from the local copy, save when it is back
    if (r.status === "error"){ S.folderOk = false; S.folderError = r.error; }
    if (mirrorOk){ state = fromMirror(); savedAt = mirrorSavedAt; source = "localStorage copy (data folder unavailable)"; }
    else { state = core.emptyState(); source = "defaults (data folder unavailable)"; }
    S.notice = `Data folder not available: ${S.folder}. Working from the local copy; changes are saved when it is back.`;
  }

  S.state = state; S.source = source; S.dirty = dirty;
  S.savedAt = savedAt || Date.now();
  S.diskSavedAt = r.status === "ok" && !r.recovered ? savedAt : (S.folderOk ? null : mirrorSavedAt);
  store.log(`data source: ${source} (${state.projects.length} projects, ${state.entries.length} entries)`);

  if (S.folderOk){ startWatch(); if (S.dirty) flush(); }
  else setFolderDown(S.folderError || "Folder not found");

  // A timer that was running while the app was not: ask before counting that time.
  checkStale(Math.max(store.readHeartbeat(), r.status === "ok" ? savedAt || 0 : 0));
  updateHeartbeat();
  if (notify) dialog.showMessageBox(parentWin(), notify);
  pushStatus();
}

// =====================================================================
// Heartbeat + stale-timer recovery
// =====================================================================
let hbTimer = null, lastBeat = 0;
const timerRunning = () => !!(S.state && core.runningTimer(S.state));
function beat(){ lastBeat = Date.now(); store.writeHeartbeat(lastBeat); }

function updateHeartbeat(){
  if (timerRunning() && !hbTimer){
    beat();
    hbTimer = setInterval(() => {
      if (Date.now() - lastBeat > STALE_TIMER_MS) checkStale(lastBeat);   // slept without a suspend event
      beat();
    }, HEARTBEAT_MS);
  } else if (!timerRunning() && hbTimer){ clearInterval(hbTimer); hbTimer = null; }
}

function checkStale(lastSeen){
  const t = S.state && core.runningTimer(S.state);
  if (!t || !lastSeen || S.recover) return;
  const seen = Math.max(lastSeen, t.start);
  if (Date.now() - seen <= STALE_TIMER_MS) return;
  S.recover = { label: t.label, start: t.start, lastSeenAt: seen, code: t.code, projectId: t.kind === "project" ? t.project.id : null };
  store.log(`timer "${t.label}" was running while the app was not; last seen ${new Date(seen).toISOString()}`);
  broadcast("recover-prompt", S.recover);
}

/** choice: "keep" (count to now) | "stop" (end at last seen) | "discard" (drop the running time). */
function resolveRecover(choice){
  const r = S.recover;
  if (!r) return { ok: true };
  S.recover = null;
  broadcast("recover-prompt", null);
  if (choice !== "stop" && choice !== "discard"){ store.log("stale timer: kept counting"); return { ok: true }; }
  const st = structuredClone(S.state);
  const t = core.runningTimer(st);
  if (!t || t.start !== r.start) return { ok: true };
  if (choice === "stop" && r.lastSeenAt - t.start >= 1000)
    st.entries.push({ id: crypto.randomUUID(), projectId: r.projectId, code: t.code, start: t.start, end: r.lastSeenAt });
  if (t.kind === "project") t.project.running = null; else st.loose = null;
  store.log(`stale timer: ${choice === "stop" ? `stopped at ${new Date(r.lastSeenAt).toISOString()}` : "discarded"}`);
  return accept(st, null);
}

// =====================================================================
// Work hours (settings in config.json, per computer)
//  - start of the work day: ask "Which project are you working on?" (once per day), and
//    optionally have Windows Task Scheduler open the app at the start time
//  - end of the shift: a timer still running is paused at the end time and the user is asked
//    "Are you still working?" (Yes resumes from the end time, so no minutes are lost)
// =====================================================================
const WH_DEFAULT = { enabled: false, start: "08:00", end: "17:00", days: [1, 2, 3, 4, 5], autoStart: true, endCheck: true, idleRemind: true, idleMinutes: 15 };
const TASK_NAME = process.env.TIME_TRACKER_TASK_NAME || "Project Time Tracker - work start";
const WH_CHECK_MS = 20 * 1000;
const HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const hmToMin = s => { const [h, m] = String(s).split(":").map(Number); return h * 60 + m; };
const fmtHm = t => new Date(t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
let askWin = null, paused = null;          // paused: { projectId, code, at, label } after a shift-end pause

function getWorkHours(){
  const c = (store && store.readConfig().workHours) || {};
  const w = { ...WH_DEFAULT, ...c };
  if (!HM_RE.test(w.start)) w.start = WH_DEFAULT.start;
  if (!HM_RE.test(w.end)) w.end = WH_DEFAULT.end;
  w.days = Array.isArray(w.days) ? [...new Set(w.days.map(Number).filter(d => d >= 0 && d <= 6))].sort() : WH_DEFAULT.days;
  w.idleMinutes = Math.min(240, Math.max(1, Math.round(Number(w.idleMinutes) || WH_DEFAULT.idleMinutes)));
  return w;
}
/** The shift that matters at `now` (today's, or yesterday's for an overnight shift), or null. */
function currentShift(w, now = Date.now()){
  const s = hmToMin(w.start), e = hmToMin(w.end);
  let best = null;
  for (const back of [1, 0]) {
    const day = new Date(now); day.setHours(0, 0, 0, 0); day.setDate(day.getDate() - back);
    if (!w.days.includes(day.getDay())) continue;
    const start = day.getTime() + s * 60000;
    let end = day.getTime() + e * 60000;
    if (end <= start) end += 86400000;                 // overnight shift, e.g. 22:00 to 06:00
    if (now >= start - 0 && now < end + 12 * 3600000) best = { key: core.ymd(start), start, end };
  }
  return best;
}
function whLog(){ return (store.readConfig().workHoursLog) || {}; }
function setWhLog(patch){ const cfg = store.readConfig(); store.writeConfig({ ...cfg, workHoursLog: { ...(cfg.workHoursLog || {}), ...patch } }); }

function checkWorkHours(){
  if (!store || !S.state) return;
  const w = getWorkHours();
  if (!w.enabled) return;
  const now = Date.now(), sh = currentShift(w, now);
  if (!sh) return;
  const log = whLog(), t = core.runningTimer(S.state);
  // start of the work day: ask once, if nothing is being timed yet
  if (now >= sh.start && now < sh.end && log.asked !== sh.key) {
    setWhLog({ asked: sh.key });
    if (!t && !S.recover) { store.log("work day started: asking which project"); showAsk("start"); }
  }
  // end of the shift: pause a timer that ran into it and ask
  if (w.endCheck && now >= sh.end && log.ended !== sh.key) {
    setWhLog({ ended: sh.key });
    if (t && t.start < sh.end && !S.recover) pauseAtShiftEnd(sh.end, t);
  }
}

function closeRunningIn(st, at){
  for (const p of st.projects) {
    if (!p.running) continue;
    if (at - p.running.start >= 1000) st.entries.push({ id: crypto.randomUUID(), projectId: p.id, code: p.running.code, start: p.running.start, end: at });
    p.running = null;
  }
  if (st.loose) {
    if (at - st.loose.start >= 1000) st.entries.push({ id: crypto.randomUUID(), projectId: null, code: st.loose.code, start: st.loose.start, end: at });
    st.loose = null;
  }
}
function startIn(st, projectId, code, at){
  const p = projectId ? st.projects.find(x => x.id === projectId) : null;
  if (p){ p.code = code; p.running = { start: at, code }; }
  else st.loose = { start: at, code };
}
function timerLabel(st, projectId, code){
  const p = projectId ? st.projects.find(x => x.id === projectId) : null;
  return p ? `${p.name} · ${code}` : code || "timer";
}

function pauseAtShiftEnd(endAt, t){
  const st = structuredClone(S.state);
  const projectId = t.kind === "project" ? t.project.id : null;
  const at = Math.max(endAt, t.start);
  closeRunningIn(st, at);
  paused = { projectId, code: t.code, at, label: timerLabel(st, projectId, t.code) };
  accept(st, null);
  store.log(`shift ended: paused "${paused.label}" at ${new Date(at).toISOString()}`);
  notify("Shift ended. Are you still working?", `Your timer (${paused.label}) was paused at ${fmtHm(at)}.`);
  showAsk("end");
}

/** Start a timer now (from the start-of-day prompt). Stops any other timer first. */
function startTimerNow(projectId, code){
  if (!S.state) return { ok: false, error: "Data is not loaded yet" };
  const c = S.state.codes.find(x => x.id === code);
  if (!c) return { ok: false, error: "Pick a charge code" };
  if (c.type === "DIRECT" && !S.state.projects.some(p => p.id === projectId)) return { ok: false, error: "A direct code needs a project" };
  const st = structuredClone(S.state), now = Date.now();
  closeRunningIn(st, now);
  startIn(st, c.type === "DIRECT" ? projectId : null, code, now);
  paused = null;
  store.log(`started from the work-day prompt: ${timerLabel(st, projectId, code)}`);
  return accept(st, null);
}
/** "Are you still working?" Yes resumes from the pause, so the time in between is counted. */
function answerShiftEnd(stillWorking){
  const p = paused; paused = null;
  if (!stillWorking || !p || !S.state) { if (p) store.log("shift ended: user is done"); return { ok: true }; }
  if (core.runningTimer(S.state)) return { ok: true };            // something else was started meanwhile
  const st = structuredClone(S.state);
  startIn(st, p.projectId && st.projects.some(x => x.id === p.projectId) ? p.projectId : null, p.code, p.at);
  store.log(`shift ended: still working, resumed "${p.label}" from ${new Date(p.at).toISOString()}`);
  return accept(st, null);
}

function notify(title, body){
  try {
    const { Notification } = require("electron");
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body, icon: ICON });
    n.on("click", () => { if (askWin && !askWin.isDestroyed()){ askWin.show(); askWin.focus(); } });
    n.show();
  } catch (e) { store.log(`notification failed: ${e.message}`); }
}

/** The start-of-day / end-of-shift question, as a small window on top of everything. */
function showAsk(kind){
  if (askWin && !askWin.isDestroyed()) askWin.close();
  const w = 440, h = kind === "end" ? 215 : 400, wa = screen.getPrimaryDisplay().workArea;
  askWin = new BrowserWindow({
    x: Math.round(wa.x + (wa.width - w) / 2), y: Math.round(wa.y + (wa.height - h) / 2), width: w, height: h,
    resizable: false, minimizable: false, maximizable: false, fullscreenable: false, alwaysOnTop: true,
    autoHideMenuBar: true, show: false, title: "Project Time Tracker", icon: ICON, backgroundColor: "#171b21",
    webPreferences: { preload: path.join(__dirname, "preload.js") },
  });
  askWin.setAlwaysOnTop(true, "screen-saver");
  askWin.loadFile("ask.html", { query: { kind } });
  askWin.once("ready-to-show", () => { if (askWin && !askWin.isDestroyed()){ askWin.show(); askWin.focus(); askWin.flashFrame(true); } });
  askWin.on("closed", () => { askWin = null; });
  if (kind === "start") notify("Your work day has started", "Which project are you working on?");
  if (kind === "idle") notify("No timer is running", `Nothing has been timed for ${getWorkHours().idleMinutes} minute${getWorkHours().idleMinutes === 1 ? "" : "s"}. Start the timer?`);
}

// ---- Windows Task Scheduler: open the app at the start of the work day ----
const xmlEsc = s => String(s).replace(/[<>&"']/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[c]));
const DAY_TAGS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
function taskXml(w){
  const today = core.ymd(Date.now());
  // packaged: the app's exe; from source (npm start): electron.exe + the app folder
  const cmd = process.execPath, args = (app.isPackaged ? "" : `"${app.getAppPath()}" `) + "--work-start";
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Opens Project Time Tracker at the start of your work day (set in the tracker under Work hours).</Description></RegistrationInfo>
  <Triggers>
    <CalendarTrigger>
      <StartBoundary>${today}T${w.start}:00</StartBoundary>
      <Enabled>true</Enabled>
      <ScheduleByWeek><DaysOfWeek>${w.days.map(d => `<${DAY_TAGS[d]} />`).join("")}</DaysOfWeek><WeeksInterval>1</WeeksInterval></ScheduleByWeek>
    </CalendarTrigger>
  </Triggers>
  <Principals><Principal id="Author"><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author"><Exec><Command>${xmlEsc(cmd)}</Command><Arguments>${xmlEsc(args)}</Arguments></Exec></Actions>
</Task>`;
}
function schtasks(args){
  return new Promise(resolve => require("child_process").execFile("schtasks.exe", args, { windowsHide: true },
    (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || "") + String(stderr || "") })));
}
async function syncStartTask(w){
  if (process.platform !== "win32") return { ok: true };
  if (w.enabled && w.autoStart && w.days.length){
    const file = path.join(app.getPath("temp"), `ptt-task-${process.pid}.xml`);
    fs.writeFileSync(file, "﻿" + taskXml(w), "utf16le");
    const r = await schtasks(["/Create", "/TN", TASK_NAME, "/XML", file, "/F"]);
    try { fs.unlinkSync(file); } catch {}
    store.log(r.ok ? `start task set: ${w.start} on days ${w.days.join(",")}` : `start task failed: ${r.out.trim()}`);
    return r.ok ? { ok: true } : { ok: false, error: "Couldn't set up the automatic start: " + r.out.trim() };
  }
  const q = await schtasks(["/Query", "/TN", TASK_NAME]);
  if (q.ok){ const d = await schtasks(["/Delete", "/TN", TASK_NAME, "/F"]); store.log(d.ok ? "start task removed" : `start task remove failed: ${d.out.trim()}`); }
  return { ok: true };
}
async function setWorkHours(input){
  const w = { ...getWorkHours(), ...(input || {}) };
  if (!HM_RE.test(w.start) || !HM_RE.test(w.end)) return { ok: false, error: "Enter a start and end time." };
  if (w.start === w.end) return { ok: false, error: "Start and end can't be the same time." };
  w.days = [...new Set((w.days || []).map(Number).filter(d => d >= 0 && d <= 6))].sort();
  if (w.enabled && !w.days.length) return { ok: false, error: "Pick at least one work day." };
  w.enabled = !!w.enabled; w.autoStart = !!w.autoStart; w.endCheck = !!w.endCheck; w.idleRemind = !!w.idleRemind;
  const mins = Math.round(Number(w.idleMinutes));
  if (w.idleRemind && !(mins >= 1 && mins <= 240)) return { ok: false, error: "Reminder minutes must be between 1 and 240." };
  w.idleMinutes = mins >= 1 && mins <= 240 ? mins : WH_DEFAULT.idleMinutes;
  const clean = { enabled: w.enabled, start: w.start, end: w.end, days: w.days, autoStart: w.autoStart, endCheck: w.endCheck,
    idleRemind: w.idleRemind, idleMinutes: w.idleMinutes };
  // a change takes effect today: the start question can come again, but a shift whose end has
  // already passed doesn't pause the timer you're running right now
  const sh = currentShift(clean);
  const log = sh && Date.now() >= sh.end ? { ended: sh.key } : {};
  store.writeConfig({ ...store.readConfig(), workHours: clean, workHoursLog: log });
  store.log(`work hours: ${clean.enabled ? `${clean.start}-${clean.end} days ${clean.days.join(",")}` : "off"}`);
  const r = await syncStartTask(clean);
  setTimeout(checkWorkHours, 1500);
  return { ...r, settings: clean };
}
setInterval(checkWorkHours, WH_CHECK_MS);

// ---- "No timer for 15 minutes: start one?" ----
// Counts only time you're at the PC with nothing being timed: a lock, or 5 minutes without mouse /
// keyboard input, restarts the count; with work hours on, only inside your shift. After "Not now"
// it asks again once the same time has passed.
const AWAY_SECONDS = 5 * 60;
let stoppedSince = Date.now(), screenLocked = false;
function checkIdleReminder(){
  if (!store || !S.state) return;
  const w = getWorkHours(), now = Date.now();
  if (!w.idleRemind || core.runningTimer(S.state)) { stoppedSince = now; return; }
  const away = screenLocked || (!process.env.TIME_TRACKER_IGNORE_AWAY && powerMonitor.getSystemIdleTime() >= AWAY_SECONDS);
  const sh = w.enabled ? currentShift(w, now) : null;
  const offShift = w.enabled && !(sh && now >= sh.start && now < sh.end);
  if (away || offShift || (askWin && !askWin.isDestroyed()) || S.recover) { stoppedSince = now; return; }
  if (now - stoppedSince >= w.idleMinutes * 60000) {
    stoppedSince = now;
    store.log(`no timer for ${w.idleMinutes} min: asking to start one`);
    showAsk("idle");
  }
}
setInterval(checkIdleReminder, WH_CHECK_MS);

// =====================================================================
// IPC
// =====================================================================
ipcMain.on("open-tracker", () => openTracker());
ipcMain.on("open-about", () => openTracker(true));
ipcMain.handle("app:about", () => ({ name: app.getName(), version: app.getVersion(), copyright: COPYRIGHT }));
ipcMain.handle("app:defaults", () => ({ codes: core.defaultCodes(), titles: core.defaultTitles() }));
ipcMain.handle("workhours:get", () => getWorkHours());
ipcMain.handle("workhours:set", (_e, w) => setWorkHours(w));
ipcMain.handle("ask:info", () => {
  const w = getWorkHours(), sh = currentShift(w);
  return { paused, start: w.start, end: w.end, shiftEnd: sh ? sh.end : null, idleMinutes: w.idleMinutes };
});
ipcMain.handle("ask:start", (_e, projectId, code) => {
  const r = startTimerNow(projectId, code);
  if (r.ok && askWin && !askWin.isDestroyed()) askWin.close();
  return r;
});
ipcMain.handle("ask:end", (_e, stillWorking) => {
  const r = answerShiftEnd(!!stillWorking);
  if (askWin && !askWin.isDestroyed()) askWin.close();
  return r;
});
ipcMain.on("ask:close", () => { if (askWin && !askWin.isDestroyed()) askWin.close(); });
ipcMain.on("quit", () => app.quit());
ipcMain.on("minimize", () => widget && widget.minimize());
// Dragging: the window follows the real cursor, read here in main, as an absolute offset from
// where it was grabbed. (Summing the page's mouse deltas drifted: the page's screenX lags the
// window's own moves, and at 125–175 % scaling every step was rounded, so the cursor slipped off.)
let dragging = null;
function stopDrag(){
  if (!dragging) return;
  clearInterval(dragging.timer); dragging = null;
  if (mode === "taskbar" && widget && !widget.isDestroyed()){
    // dropped: that's the new preferred spot; slide into the nearest gap if it's on an icon
    tbWantX = widget.getBounds().x;
    avoidIcons().then(() => { if (widget && !widget.isDestroyed()){ tbWantX = widget.getBounds().x; savePos(); } });
  }
  savePos();
}
ipcMain.on("drag-start", (_e, dx, dy) => {
  if (!widget) return;
  stopDrag();
  const c = screen.getCursorScreenPoint();
  const [wx, wy] = widget.getPosition();
  // dx/dy: how far the pointer already moved before the drag threshold was crossed
  const d = { cx: c.x - Math.round(dx || 0), cy: c.y - Math.round(dy || 0), wx, wy, lx: wx, ly: wy };
  d.timer = setInterval(() => {
    if (!widget || widget.isDestroyed()) return stopDrag();
    const p = screen.getCursorScreenPoint();
    const x = d.wx + p.x - d.cx, y = d.wy + p.y - d.cy;
    if (x === d.lx && y === d.ly) return;
    d.lx = x; d.ly = y;
    // setBounds (not setPosition) so the size is re-applied on every step.
    // On the taskbar it only slides sideways, onto whichever screen's taskbar the cursor is over.
    widget.setBounds(mode === "taskbar"
      ? tbBounds(x, curH, screen.getDisplayNearestPoint(p))
      : { x, y, width: curW, height: curH });
  }, 8);
  dragging = d;
});
ipcMain.on("drag-end", stopDrag);
// The widget page asks for its height. Round: just the button while running, full otherwise
// (anchored at the top). Taskbar: the bar, or bar + list (anchored to the taskbar, grows up).
ipcMain.on("widget-height", (_e, h) => {
  if (!widget || widget.isDestroyed() || mode === "taskbar") return;   // taskbar: fixed size
  const max = H;
  const want = Math.max(30, Math.min(max, Math.round(Number(h) || max)));
  const b = widget.getBounds();
  if (want === curH && b.height === curH) return;   // compare with the real size: scaling can round it
  curH = want;
  // growing back near the bottom of the screen: move up so the panel stays visible
  const wa = screen.getDisplayMatching(b).workArea;
  const y = Math.max(wa.y, Math.min(b.y, wa.y + wa.height - curH));
  widget.setBounds({ x: b.x, y, width: curW, height: curH });
});
// the page reports whether the mouse is over something it shows (button, label, list, dot)
// Click-through: the page reports what it draws; here the real cursor is checked against it
// ~25 times a second, so the widget only catches clicks on its visible parts. (Mouse events in
// the page missed the cursor leaving straight from the button, leaving the window blocking.)
let hotShapes = [], ignoring = true, cursorInside = false;
ipcMain.on("widget-hot", (e, shapes) => {
  if (widget && !widget.isDestroyed() && e.sender === widget.webContents && Array.isArray(shapes)) { hotShapes = shapes; checkHot(); }
});
function checkHot(){
  if (!widget || widget.isDestroyed()) return;
  const b = widget.getContentBounds(), c = screen.getCursorScreenPoint();
  const x = c.x - b.x, y = c.y - b.y;
  const inside = x >= 0 && y >= 0 && x < b.width && y < b.height;
  if (cursorInside && !inside && !dragging) widget.webContents.send("widget-pointer-out");
  cursorInside = inside;
  const onShape = inside && hotShapes.some(s => s.r != null
    ? (x - s.cx) ** 2 + (y - s.cy) ** 2 <= s.r * s.r
    : x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h);
  const ignore = !(onShape || dragging);
  if (ignore !== ignoring){ ignoring = ignore; widget.setIgnoreMouseEvents(ignore, { forward: true }); }
  keepAboveTaskbar(c, inside);
}
setInterval(checkHot, 40);

// Clicking the taskbar raises it above every other always-on-top window, the bar included.
// While the mouse is over the taskbar (or the bar), put the bar back on top on every check (~40 ms)
// instead of waiting for the slower general re-check.
let lastRaise = 0;
function keepAboveTaskbar(c, inside){
  if (mode !== "taskbar" || !widget.isVisible() || Date.now() - lastRaise < 35) return;
  const d = screen.getDisplayNearestPoint(c), tb = taskbarRect(d);
  const overTaskbar = c.y >= tb.y - 2 && c.y <= tb.y + tb.height + 2 && c.x >= d.bounds.x && c.x < d.bounds.x + d.bounds.width;
  if (!overTaskbar && !inside) return;
  lastRaise = Date.now();
  widget.moveTop();
}
ipcMain.handle("widget:getMode", () => mode);
ipcMain.handle("widget:setMode", (_e, m) => setMode(m));

ipcMain.handle("data:load", async (_e, arg) => {
  await ensureResolved(arg && arg.mirror);
  return { state: S.state, savedAt: S.savedAt, source: S.source };
});
ipcMain.handle("data:save", (e, state) => accept(state, e.sender));
ipcMain.handle("recover:pending", () => S.recover);
ipcMain.handle("recover:resolve", (_e, choice) => resolveRecover(choice));
ipcMain.handle("storage:getInfo", () => info());
ipcMain.handle("storage:openFolder", async () => {
  const err = await shell.openPath(S.folder);
  return { ok: !err, error: err || undefined };
});
ipcMain.handle("storage:chooseFolder", e => chooseFolder(BrowserWindow.fromWebContents(e.sender)));

async function chooseFolder(win){
  const r = await dialog.showOpenDialog(win, {
    title: "Choose data folder", defaultPath: S.folder || store.defaultFolder, buttonLabel: "Use this folder",
    properties: ["openDirectory", "createDirectory"],
  });
  if (r.canceled || !r.filePaths[0]) return info();
  const folder = r.filePaths[0];
  if (S.folderOk && path.resolve(folder).toLowerCase() === path.resolve(S.folder).toLowerCase()) return info();
  const c = store.checkFolder(folder);
  if (!c.ok){
    await dialog.showMessageBox(win, { type: "error", message: "That folder can't be used.", detail: `${folder}\n${c.error}` });
    return info();
  }
  const existing = store.readDataFile(folder);
  if (existing.status === "ok" || existing.status === "corrupt"){
    const { response } = await dialog.showMessageBox(win, {
      type: "question", buttons: ["Load the data in that folder", "Overwrite it with my current data", "Cancel"],
      defaultId: 0, cancelId: 2, message: "That folder already has time tracker data.",
      detail: `${folder}\n\nLoad: switch to the data saved there. Your current data stays in ${S.folder}.\n` +
              `Overwrite: replace it with your current data. Its old file is kept in backups/time-tracker-data.prev.json.`,
    });
    if (response === 2) return info();
    if (response === 0){
      const l = store.load(folder);
      if (l.status !== "ok"){
        await dialog.showMessageBox(win, { type: "error", message: "The data in that folder can't be read.", detail: `${l.error || l.status}${l.corruptKeptAs ? `\nKept as ${l.corruptKeptAs}` : ""}` });
        return info();
      }
      switchFolder(folder);
      adopt(l.state, l.savedAt, `loaded from ${folder}`);
      if (l.recovered){ S.dirty = true; S.notice = `Data restored from ${l.source} in the new folder.`; flush(); }
      return info();
    }
    if (existing.status === "corrupt") store.load(folder);     // keep the damaged copy before overwriting
  }
  switchFolder(folder);
  S.dirty = true; flush();
  return info();
}

function switchFolder(folder){
  if (S.dirty && S.folderOk) flush();                            // old folder gets the latest first
  S.folder = folder; S.folderOk = true; S.folderError = null; S.diskSavedAt = null; S.notice = "";
  clearInterval(folderTimer); folderTimer = null;
  store.writeConfig({ ...store.readConfig(), dataFolder: folder });
  store.log(`data folder changed to ${folder}`);
  startWatch();
}

// =====================================================================
// App lifecycle
// =====================================================================
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", (_e, argv) => {
    if (widget){ widget.show(); widget.focus(); }
    // opened again by the work-start task while already running: ask now if it's due
    if (argv.includes("--work-start")) checkWorkHours();
  });
  // Groups both windows under the app's own taskbar icon instead of Electron's.
  app.setAppUserModelId("com.projecttimetracker.app");   // = build.appId, so installed shortcuts group with the app
  app.whenReady().then(async () => {
    store = createStorage({ userData: app.getPath("userData"), documents: app.getPath("documents") });
    store.log(`start: userData=${app.getPath("userData")} packaged=${app.isPackaged}`);
    showSplash();
    await setupFolder();
    createWidget();
    powerMonitor.on("suspend", () => { if (timerRunning()) beat(); flush(); });
    powerMonitor.on("lock-screen", () => { if (timerRunning()) beat(); });
    powerMonitor.on("resume", () => { checkStale(store.readHeartbeat()); if (timerRunning()) beat(); });
    for (const ev of ["display-metrics-changed", "display-added", "display-removed"]) screen.on(ev, onDisplaysChanged);
    powerMonitor.on("resume", () => setTimeout(checkWorkHours, 3000));
    powerMonitor.on("unlock-screen", () => setTimeout(checkWorkHours, 1500));
    powerMonitor.on("lock-screen", () => { screenLocked = true; });
    powerMonitor.on("unlock-screen", () => { screenLocked = false; stoppedSince = Date.now(); });
    powerMonitor.on("resume", () => { stoppedSince = Date.now(); });
    setTimeout(checkWorkHours, 3000);          // work day already started when the app opens? ask
  });
  app.on("before-quit", () => { if (store && timerRunning()) beat(); flush(); });
  app.on("will-quit", () => { flush(); stopWatch(); stopScanner(); });
  app.on("window-all-closed", () => app.quit());
}
