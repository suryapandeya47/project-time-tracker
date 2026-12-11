// Copyright © 2026 Surya P Pandeya. All rights reserved.
// Builds the Windows installer:  npm run installer
//   -> installer/Project Time Tracker Setup <version>.exe
// One file to share. It installs per user (no admin rights) into %LOCALAPPDATA%\Programs,
// adds Start menu + desktop shortcuts and an uninstaller (Settings > Apps), and starts the app.
// Installing a newer one over it keeps each person's data and settings.
// Settings are in package.json "build"; electron-builder works in out/installer-build and only
// the finished Setup.exe is copied to installer/.
const fs = require("fs");
const path = require("path");
const { build, Platform } = require("electron-builder");

const root = __dirname;
const pkg = require("./package.json");
const outDir = path.join(root, "installer");
const workDir = path.join(root, pkg.build.directories.output);

(async () => {
  fs.rmSync(workDir, { recursive: true, force: true });
  const files = await build({ targets: Platform.WINDOWS.createTarget(["nsis"]), projectDir: root });
  const setup = files.find(f => /Setup .*\.exe$/i.test(path.basename(f)));
  if (!setup) throw new Error("electron-builder did not produce a Setup .exe:\n" + files.join("\n"));
  fs.mkdirSync(outDir, { recursive: true });
  const dest = path.join(outDir, path.basename(setup));
  fs.copyFileSync(setup, dest);
  fs.rmSync(workDir, { recursive: true, force: true });
  console.log(`Installer: ${dest} (${(fs.statSync(dest).size / 1048576).toFixed(0)} MB)`);
})().catch(e => { console.error("Building the installer failed:", e.message); process.exit(1); });
