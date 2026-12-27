import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain } from "electron";
import { clean, disk, giveBackDockerSpace, GROUPS, scan } from "./cleaner.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOME = homedir();
// An app opened from Finder does not get the terminal's PATH, where docker is.
process.env.PATH = `${process.env.PATH ?? "/usr/bin:/bin"}:/opt/homebrew/bin:/usr/local/bin`;

let window, busy = false;
let items = new Map(); // what the last scan found; the window can only name these
const send = (event) => window && !window.isDestroyed() && window.webContents.send("event", event);
const only = async (work) => {
  if (busy) return;
  busy = true;
  try {
    await work();
  } finally {
    busy = false;
  }
};

ipcMain.handle("start", async () => ({ groups: GROUPS, disk: await disk(HOME) }));
ipcMain.handle("scan", () => only(async () => {
  items = new Map();
  await scan({
    home: HOME,
    found: (item) => {
      items.set(item.id, item);
      const { action, ...visible } = item;
      send({ type: "item", item: visible });
    },
    problem: (group, text) => send({ type: "problem", group, text }),
  });
  send({ type: "scanned", disk: await disk(HOME) });
}));
ipcMain.handle("clean", (_, ids) => only(async () => {
  const before = await disk(HOME);
  let docker = false;
  // Containers first, because an image cannot go while its container is there.
  const chosen = ids.map((id) => items.get(id)).filter(Boolean).sort((a, b) => b.id.startsWith("docker:c:") - a.id.startsWith("docker:c:"));
  for (const item of chosen) {
    send({ type: "cleaning", id: item.id });
    try {
      await clean(item, HOME);
      items.delete(item.id);
      docker ||= item.group === "docker";
      send({ type: "cleaned", id: item.id });
    } catch (error) {
      send({ type: "failed", id: item.id, error: (error.stderr || error.message).trim().split("\n").at(-1) });
    }
  }
  if (docker) await giveBackDockerSpace();
  send({ type: "finished", before, disk: await disk(HOME) });
}));

function open() {
  window = new BrowserWindow({
    width: 980, height: 780, minWidth: 700, minHeight: 480, title: `Marsic Cleanup ${app.getVersion()}`,
    webPreferences: { preload: path.join(HERE, "preload.cjs"), sandbox: true, contextIsolation: true },
  });
  window.on("page-title-updated", (event) => event.preventDefault()); // keep the version in the title
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.loadFile(path.join(HERE, "index.html"));
}
if (app.requestSingleInstanceLock()) {
  app.on("second-instance", () => { window?.restore(); window?.focus(); });
  app.whenReady().then(open);
  app.on("window-all-closed", () => app.quit());
  process.on("unhandledRejection", (error) => dialog.showErrorBox("Something went wrong", String(error?.message ?? error)));
} else app.quit();
