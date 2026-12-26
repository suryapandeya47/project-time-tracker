// Copyright © 2026 Surya P Pandeya. All rights reserved.
const { contextBridge, ipcRenderer } = require("electron");

// Subscribe to a main -> renderer channel; returns an unsubscribe function.
function on(channel, cb){
  const h = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
}

contextBridge.exposeInMainWorld("desktop", {
  openTracker: () => ipcRenderer.send("open-tracker"),
  /** Open the tracker window with its About box (name, version, copyright). */
  openAbout: () => ipcRenderer.send("open-about"),
  /** { name, version, copyright } */
  about: () => ipcRenderer.invoke("app:about"),
  onShowAbout: cb => on("show-about", cb),
  /** The default charge codes / project titles (defaults.local.json, or the built-in examples). */
  defaults: () => ipcRenderer.invoke("app:defaults"),

  /** Work hours: { enabled, start "HH:MM", end "HH:MM", days [0=Sun..6], autoStart, endCheck } */
  workHours: {
    get: () => ipcRenderer.invoke("workhours:get"),
    set: w => ipcRenderer.invoke("workhours:set", w),
  },
  /** The start-of-day / end-of-shift question window. */
  ask: {
    info: () => ipcRenderer.invoke("ask:info"),
    start: (projectId, code) => ipcRenderer.invoke("ask:start", projectId, code),
    end: stillWorking => ipcRenderer.invoke("ask:end", stillWorking),
    close: () => ipcRenderer.send("ask:close"),
  },
  quit: () => ipcRenderer.send("quit"),
  minimize: () => ipcRenderer.send("minimize"),
  dragStart: (dx, dy) => ipcRenderer.send("drag-start", dx, dy),
  dragEnd: () => ipcRenderer.send("drag-end"),
  setHeight: (h) => ipcRenderer.send("widget-height", h),
  /** Widget style: "taskbar" (button on the taskbar) or "round" (floating round button). */
  widget: {
    getMode: () => ipcRenderer.invoke("widget:getMode"),
    setMode: m => ipcRenderer.invoke("widget:setMode", m),
    onBlur: cb => on("widget-blur", cb),
    /** taskbar: true = let clicks through to the windows underneath (mouse over empty space). */
    /** The shapes the page draws ({x,y,w,h} rects or {cx,cy,r} circles, page coordinates):
     *  clicks there go to the widget, everywhere else in the window passes through. */
    setHot: shapes => ipcRenderer.send("widget-hot", shapes),
    /** cb() when the cursor leaves the widget window. */
    onPointerOut: cb => on("widget-pointer-out", cb),
  },

  data: {
    /** mirror: this window's localStorage copy, used only if the data file doesn't exist yet. */
    load: mirror => ipcRenderer.invoke("data:load", { mirror }),
    save: state => ipcRenderer.invoke("data:save", state),
    onChanged: cb => on("data-changed", p => cb(p.state, p)),
    /** cb(prompt) when a stale timer needs a decision; cb(null) once it has been answered. */
    onRecoverPrompt: cb => {
      const off = on("recover-prompt", cb);
      ipcRenderer.invoke("recover:pending").then(p => { if (p) cb(p); });
      return off;
    },
    resolveRecover: choice => ipcRenderer.invoke("recover:resolve", choice),
  },

  storage: {
    getInfo: () => ipcRenderer.invoke("storage:getInfo"),
    onStatus: cb => on("storage-status", cb),
    chooseFolder: () => ipcRenderer.invoke("storage:chooseFolder"),
    openFolder: () => ipcRenderer.invoke("storage:openFolder"),
  },
});
