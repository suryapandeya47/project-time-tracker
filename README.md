# Project Time Tracker

Project time tracker with charge codes, built with Electron.

## Widget styles (version 2.0)

Pick the style in the tracker window (☰), in the bar at the top: **Widget: Taskbar button / Round widget**. Switching keeps your data and any running timer.

- **Taskbar button** (default): a START/STOP bar sitting on the Windows taskbar, so it doesn't cover other apps.
  - While running it shows `■ STOP` and the time. Hover over it to see the project and charge code.
  - When you stop, the charge-code list pops up above it. Pick a code (and a project for direct codes), then click START. The list closes again.
  - **▲** (next to START and STOP) opens or closes the list, for example to switch the code mid-timer or to reach **☰ Tracker**, **ⓘ** and **✕**. Clicking elsewhere or pressing Esc closes it.
  - Drag the bar to slide it along the taskbar; it remembers the spot. It never sits on the taskbar's icons: dropped on them, it snaps to the nearest free gap, and if opening apps makes the icons grow under it, it moves aside (and returns once there's room). It stays visible over full-screen apps.
- **Round widget**: the original floating round button with the list below it.

## Setup

Requires [Node.js](https://nodejs.org/). In the project folder:

```powershell
npm install
```

## Open the app from any terminal

Register the `time-tracker` command once, from the project folder:

```powershell
npm link
```

Then, from any folder in PowerShell, cmd or Git Bash:

```powershell
time-tracker
```

The app starts and the terminal is free to use again; closing the terminal does not close the app. Only one copy runs at a time, so if the tracker is already open, the command brings the existing widget to the front.

The command points at this project folder. If you move the folder, run `npm link` again from its new location. To remove the command:

```powershell
npm unlink -g project-time-tracker
```

## Work hours (version 2.1)

In the tracker window, the **Work hours** card sets your shift (for example 7:00 AM – 4:00 PM, or 8:00 AM – 5:00 PM; overnight shifts work too) and your work days. Settings are saved per computer.

- **Start of the work day:** the tracker opens by itself (a Windows Task Scheduler entry for your user, no admin rights; if the PC was off or asleep it opens as soon as you're back) and asks **"Which project are you working on?"** It pre-selects what you worked on last; **Start timer** starts it, **Not now** closes it. It asks once a day, and only if no timer is running.
- **End of the shift:** if a timer is still running, it's paused at the end time, and a notification and a window ask **"Are you still working?"**: **Yes, keep tracking** carries on from the end time (no minutes lost); **No, I'm done** leaves it stopped. Timers you start after your shift ends (overtime) aren't paused.
- Turning **Use work hours** off removes the scheduled task.
- **No timer for 15 minutes:** a window asks **"Start the timer?"** (same pickers, last project and code pre-selected). Only time you're at the PC counts (a lock, or 5 minutes without mouse/keyboard, restarts the count); with work hours on, only during your shift. **Not now** asks again after another 15 minutes. Turn it off or change the minutes in the Work hours card (it works with work hours off too).
- Once set up, the card shows a summary of your hours; click **Edit work hours** to change them (**Cancel** keeps the saved ones).

The cards below **New project** (Work hours, Project titles, Add time manually, Charge codes) fold open and closed with a click on their title; the app remembers which ones you keep open.

## Your default charge codes and project titles

The app ships with a few generic example codes and titles. To start every new install with your own lists, put them in `defaults.local.json` in the project folder:

```json
{
  "codes":  [ { "id": "DES", "label": "Design", "type": "DIRECT", "leave": false } ],
  "titles": [ { "name": "Product A", "color": "#1d4ed8" } ]
}
```

- `type` is `DIRECT` (booked to a project) or `INDIRECT`; `leave: true` marks leave codes such as holiday.
- The file is kept out of git (`.gitignore`), so your lists are never uploaded. `npm start`, `npm run build` and `npm run installer` all include it.
- It only sets the starting lists and what **Restore default codes / titles** brings back; each person's own codes and titles live in their data file.

## Share it: one-file installer

```powershell
npm.cmd run installer
```

This makes `installer\Project Time Tracker Setup <version>.exe`, a single file to send to colleagues.

- **No admin rights:** it installs for the current user into `%LOCALAPPDATA%\Programs\Project Time Tracker`, adds Start menu and desktop shortcuts, and starts the app. Uninstall from **Settings → Apps**.
- **First launch** asks each person where to save their own data. Nobody else's data is included.
- **Updates:** send a newer Setup.exe and install it over the old one. Data and settings are kept, and uninstalling also keeps them.
- **The app isn't code-signed**, so Windows SmartScreen shows "Windows protected your PC" once: **More info → Run anyway**. On company-managed PCs, IT may need to allow it.
- The installer settings are in `package.json` under `"build"`. The first build downloads the installer tools (NSIS) from GitHub.

## Other ways to run it

- `npm start`: run from the project folder (keeps the terminal attached).
- `npm run build`: build a standalone `dist/Project Time Tracker/Project Time Tracker.exe` folder (no installer).

## Where your data is saved

On first launch the app asks for a data folder (default `Documents\TimeTracker`). You can change it any time in the tracker window with **Change folder…**. The folder holds:

| File | What it is |
|---|---|
| `time-tracker-data.json` | All projects, codes and time entries. This is the source of truth. |
| `time-entries.csv` | One row per entry per day (entries crossing midnight are split), kept up to date for Excel / Power BI. |
| `daily-summary.csv` | Hours per day × project × charge code. |
| `backups/` | `time-tracker-data.prev.json` (the version before the last save) and the first save of each day for the last 30 days. |

- Every change is saved automatically within about half a second.
- Running timers are not in the CSVs until they are stopped; the in-app Reports include them live.
- Sum the `hours_exact` column to match the app's totals exactly. The `hours` column is rounded to 2 decimals per row, so summing many rows can be off by 0.01.
- If a CSV is open in Excel, the JSON still saves and the CSV is rewritten once Excel releases it.
- If a timer was running while the app was closed, killed or asleep for more than 5 minutes, the app asks whether to keep the time, stop the timer at the last moment it was seen, or discard it.
- App settings (chosen folder, widget position, heartbeat, `storage.log`) are in `%APPDATA%\Project Time Tracker`.

---

Copyright © 2026 Surya P Pandeya. All rights reserved.
