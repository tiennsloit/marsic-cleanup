// Finds things that can be deleted, and deletes the chosen ones. Scanning never changes anything.
import { execFile } from "node:child_process";
import { lstat, readdir, realpath, statfs } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const MIN_PROJECT = 50e6; // smaller project folders only make the list long
const MAX_DEPTH = 7;

export const GROUPS = [
  { id: "xcode", name: "Xcode temporary files", safe: true, note: "Made again by the next build, or copied again when you connect the device." },
  { id: "caches", name: "Download caches", safe: true, note: "Downloaded again when needed." },
  { id: "projects", name: "Rebuildable folders in ~/Projects", safe: true, note: "node_modules comes back with npm install, the others with the next build. Close a project before cleaning it." },
  { id: "installers", name: "Old installers", safe: false, note: "Your apps' own builds keep their newest version." },
  { id: "simulators", name: "iPhone and iPad simulators", safe: false, note: "Deletes the simulator with its apps and test data. Add a new one in Xcode." },
  { id: "archives", name: "Xcode archives", safe: false, note: "Needed to read crash reports of a version you released." },
  { id: "docker", name: "Docker", safe: false, note: "Containers and volumes can hold data that exists nowhere else, such as databases." },
];

// ---- Small helpers
async function run(command, args, options = {}) {
  const { stdout } = await exec(command, args, { maxBuffer: 64e6, ...options });
  return stdout;
}
const attempt = (promise, fallback) => promise.catch(() => fallback);
const list = (dir) => attempt(readdir(dir, { withFileTypes: true }), []);
const exists = async (file) => Boolean(await attempt(lstat(file), null));
const running = async (name) => Boolean(await attempt(run("/usr/bin/pgrep", ["-ax", name]), ""));

async function size(paths) {
  // du also reports an error for one unreadable file; its total is still useful
  const out = await run("/usr/bin/du", ["-skxc", "--", ...paths]).catch((error) => error.stdout ?? "");
  return Number(out.trim().split("\n").at(-1)?.split("\t")[0] || 0) * 1024;
}
export async function disk(home) {
  const { bavail, blocks, bsize } = await statfs(home);
  return { free: bavail * bsize, total: blocks * bsize };
}
function limiter(max) {
  let active = 0;
  const queue = [];
  return async (work) => {
    if (active >= max) await new Promise((resolve) => queue.push(resolve));
    active++;
    try {
      return await work();
    } finally {
      active--;
      queue.shift()?.();
    }
  };
}
// "887MB", "1.2GB" (Docker counts in thousands)
export function parseSize(text) {
  const [, number, unit] = String(text).match(/([\d.]+)\s*([kKMGT]?)i?B/) ?? [];
  return number ? Math.round(number * { "": 1, k: 1e3, K: 1e3, M: 1e6, G: 1e9, T: 1e12 }[unit]) : 0;
}
function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}
// Everything but the newest version of each file, e.g. of App-1.0.1.dmg and App-1.0.2.dmg only the first.
export function olderVersions(names) {
  const found = names.flatMap((name) => {
    const match = name.match(/(\d+)\.(\d+)\.(\d+)/);
    return match && /\.(dmg|exe|msi|zip|deb|rpm|AppImage|pkg|blockmap)$/.test(name)
      ? [{ name, product: name.slice(0, match.index) + name.slice(match.index + match[0].length), version: match.slice(1).map(Number) }] : [];
  });
  const newest = {};
  for (const { product, version } of found) {
    if (!newest[product] || compareVersions(version, newest[product]) > 0) newest[product] = version;
  }
  return found.filter(({ product, version }) => compareVersions(version, newest[product]) < 0).map(({ name }) => name);
}

// ---- What a folder in a project is; undefined means: leave it alone.
async function rebuildable(dir) {
  const parent = path.dirname(dir), name = path.basename(dir);
  let kind;
  if (name === "node_modules") kind = await exists(path.join(parent, "package.json")) && "npm packages";
  else if (name === "target") kind = await exists(path.join(parent, "Cargo.toml")) && "Rust build";
  else if (name === ".next") kind = await exists(path.join(parent, "package.json")) && "Next.js build";
  else if (await exists(path.join(dir, "ModuleCache.noindex")) && await exists(path.join(dir, "info.plist"))) kind = "Xcode build";
  if (!kind) return undefined;
  return await tracked(parent, name) ? undefined : kind;
}
// Files that are in git are somebody's work, whatever the folder is called.
async function tracked(cwd, ...names) {
  return Boolean((await attempt(run("/usr/bin/git", ["-C", cwd, "ls-files", "--", ...names]), "")).trim());
}

async function* projectFolders(dir, depth = 0) {
  for (const entry of await list(dir)) {
    if (!entry.isDirectory() || entry.name === ".git" || entry.name.endsWith(".app")) continue; // links are not directories here
    const full = path.join(dir, entry.name);
    const kind = await rebuildable(full);
    if (kind) yield { full, kind };
    else if (entry.name !== "node_modules") {
      if (/^(dist|release|releases|out)$/.test(entry.name)) yield { full, output: true };
      if (depth < MAX_DEPTH) yield* projectFolders(full, depth + 1);
    }
  }
}

// ---- Scan
// `found(item)` is called for every item; `item.action` says how to delete it and never leaves the main process.
export async function scan({ home, found, problem = () => {} }) {
  const at = (...parts) => path.join(home, ...parts);
  const measure = limiter(4);
  const jobs = [];
  const add = (item, paths, minimum = 1e6) => jobs.push(measure(async () => {
    const bytes = await size(paths);
    const info = await attempt(lstat(paths[0]), null);
    if (info && bytes >= minimum) found({ modified: info.mtimeMs, ...item, id: `${item.group}:${paths[0]}`, bytes, action: { type: "paths", paths, ...item.action } });
  }));

  const xcode = at("Library/Developer/Xcode");
  for (const kind of ["iOS", "watchOS", "tvOS", "visionOS"]) {
    for (const entry of await list(path.join(xcode, `${kind} DeviceSupport`))) {
      if (entry.isDirectory()) add({ group: "xcode", name: `Debugging files for ${entry.name}` }, [path.join(xcode, `${kind} DeviceSupport`, entry.name)]);
    }
  }
  for (const entry of await list(path.join(xcode, "DerivedData"))) {
    if (entry.isDirectory()) {
      add({ group: "xcode", name: `Build files of ${entry.name.replace(/-[a-z]{28}$/, "")}`, action: { closed: ["Xcode", "xcodebuild"] } },
        [path.join(xcode, "DerivedData", entry.name)]);
    }
  }
  for (const day of await list(path.join(xcode, "Archives"))) {
    for (const entry of await list(path.join(xcode, "Archives", day.name))) {
      if (entry.name.endsWith(".xcarchive")) add({ group: "archives", name: entry.name.replace(".xcarchive", "") }, [path.join(xcode, "Archives", day.name, entry.name)]);
    }
  }

  for (const [name, folder, closed] of [
    ["Homebrew", "Library/Caches/Homebrew"], ["Go", "Library/Caches/go-build"], ["Rust Windows tools (cargo-xwin)", "Library/Caches/cargo-xwin"],
    ["Electron", "Library/Caches/electron"], ["electron-builder", "Library/Caches/electron-builder"], ["node-gyp", "Library/Caches/node-gyp"],
    ["Swift packages", "Library/Caches/org.swift.swiftpm", ["Xcode", "xcodebuild"]], ["CocoaPods", "Library/Caches/CocoaPods"],
    ["Postman updates", "Library/Caches/com.postmanlabs.mac.ShipIt"], ["pip (Python)", "Library/Caches/pip"], ["Yarn", "Library/Caches/Yarn"],
    ["npm", ".npm/_cacache"], ["Gradle", ".gradle/caches"],
    ["Google Chrome (keeps logins and bookmarks)", "Library/Caches/Google/Chrome", ["Google Chrome"]],
  ]) {
    if (await exists(at(folder))) add({ group: "caches", name, action: { closed } }, [at(folder)]);
  }

  for (const entry of await list(at("Downloads"))) {
    if (entry.isFile() && /\.(dmg|pkg|iso)$/i.test(entry.name)) add({ group: "installers", name: entry.name, note: "Downloads" }, [at("Downloads", entry.name)]);
  }

  const projects = (async () => {
    for await (const { full, kind, output } of projectFolders(at("Projects"))) {
      const where = path.relative(at("Projects"), full);
      if (kind) add({ group: "projects", name: where, note: kind, action: { recheck: true, closed: kind === "Xcode build" ? ["xcodebuild"] : undefined } }, [full], MIN_PROJECT);
      else if (output) {
        const old = olderVersions((await list(full)).filter((e) => e.isFile()).map((e) => e.name));
        if (old.length && !await tracked(full, ...old)) {
          add({ group: "installers", name: `${where}, older versions`, note: `${old.length} older ${old.length === 1 ? "file" : "files"}; the newest version stays` }, old.map((name) => path.join(full, name)));
        }
      }
    }
  })();

  await Promise.all([
    projects,
    simulators({ home, found, measure }).catch((error) => problem("simulators", short(error))),
    docker({ found }).catch((error) => problem("docker", /daemon|connect|ENOENT/i.test(`${error.stderr} ${error.message}`) ? "Docker is not running." : short(error))),
  ]);
  await Promise.all(jobs);
}
const short = (error) => (error.stderr || error.message || String(error)).trim().split("\n").at(-1);

async function simctl(...args) {
  const xcode = (await list("/Applications")).find((entry) => /^Xcode.*\.app$/.test(entry.name));
  if (!xcode) throw new Error("Xcode is not installed.");
  return run("/usr/bin/xcrun", ["simctl", ...args], { env: { ...process.env, DEVELOPER_DIR: `/Applications/${xcode.name}/Contents/Developer` } });
}
async function simulators({ home, found, measure }) {
  const folder = path.join(home, "Library/Developer/CoreSimulator/Devices");
  if (!await exists(folder)) return;
  const { devices } = JSON.parse(await simctl("list", "devices", "-j"));
  await Promise.all(Object.entries(devices).flatMap(([runtime, all]) => all.map((device) => measure(async () => {
    const dir = path.join(folder, device.udid);
    if (!await exists(dir)) return;
    const apps = [];
    for (const app of await list(path.join(dir, "data/Containers/Bundle/Application"))) {
      const bundle = (await list(path.join(app.parentPath, app.name))).find((entry) => entry.name.endsWith(".app"));
      if (bundle && !/Runner\.app$/.test(bundle.name)) apps.push(bundle.name.replace(".app", ""));
    }
    found({
      id: `simulators:${device.udid}`, group: "simulators", name: `${device.name}, ${runtime.split(".").at(-1).replace("-", " ").replaceAll("-", ".")}`,
      note: device.state !== "Shutdown" ? "Switched on" : apps.length ? `Has ${[...new Set(apps)].join(", ")}` : "No apps", bytes: await size([dir]),
      modified: device.lastBootedAt ? Date.parse(device.lastBootedAt) : undefined, action: { type: "simulator", udid: device.udid },
    });
  }))));
}

async function docker({ found }) {
  const json = async (...args) => (await run("docker", args, { timeout: 60000 })).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const containers = await json("ps", "-a", "--size", "--no-trunc", "--format", "{{json .}}");
  for (const c of containers.filter(({ State }) => State === "exited" || State === "created")) {
    found({ id: `docker:c:${c.ID}`, group: "docker", name: `Container ${c.Names}`, note: `${c.Image.replace(/^sha256:(.{12}).*/, "$1")}, ${c.Status}`, bytes: parseSize(c.Size), action: { type: "docker", args: ["container", "rm", c.ID] } });
  }
  const [{ Images = [], Volumes = [] } = {}] = await json("system", "df", "-v", "--format", "{{json .}}");
  for (const image of Images.filter((i) => Number(i.Containers) === 0)) {
    const name = image.Repository === "<none>" ? image.ID : `${image.Repository}:${image.Tag}`;
    found({ id: `docker:i:${name}`, group: "docker", name: `Image ${name}`, note: `Not used by a container, made ${image.CreatedSince}`, bytes: parseSize(image.UniqueSize), action: { type: "docker", args: ["image", "rm", name] } });
  }
  const unused = Volumes.filter((v) => Number(v.Links) === 0);
  for (const v of unused.filter(({ Name }) => !/^[0-9a-f]{64}$/.test(Name))) {
    found({ id: `docker:v:${v.Name}`, group: "docker", name: `Volume ${v.Name}`, note: "Data; not used by a container", bytes: parseSize(v.Size), action: { type: "docker", args: ["volume", "rm", v.Name] } });
  }
  const unnamed = unused.filter(({ Name }) => /^[0-9a-f]{64}$/.test(Name));
  if (unnamed.length) {
    found({
      id: "docker:unnamed", group: "docker", name: `${unnamed.length} volumes without a name`, note: "Data left by deleted containers",
      bytes: unnamed.reduce((sum, v) => sum + parseSize(v.Size), 0), action: { type: "docker", args: ["volume", "rm", ...unnamed.map((v) => v.Name)] },
    });
  }
}

// ---- Delete
export async function clean(item, home) {
  const { action } = item;
  for (const name of action.closed ?? []) if (await running(name)) throw new Error(`Close ${name} first`);
  if (action.type === "simulator") await simctl("delete", action.udid);
  else if (action.type === "docker") await run("docker", action.args); // no force: Docker refuses anything in use
  else {
    for (const target of action.paths) await assertInside(target, home);
    if (action.recheck && !await rebuildable(action.paths[0])) throw new Error("The folder has changed; check again");
    await remove(action.paths);
  }
}
// Never through a link, and never a folder near the top of the home folder.
export async function assertInside(target, home) {
  const root = await realpath(home);
  const real = await realpath(target);
  const expected = path.join(await realpath(path.dirname(target)), path.basename(target));
  const parts = path.relative(root, real).split(path.sep);
  if (real !== expected || parts[0] === ".." || parts.length < 2 || path.relative(home, target).startsWith("..")
    || real !== path.join(root, path.relative(home, target))) throw new Error("Not deleted: the folder is a link or not where it should be");
}
async function remove(paths) {
  const rm = () => run("/bin/rm", ["-rf", "--", ...paths]);
  await rm().catch(async () => {
    await run("/bin/chmod", ["-R", "u+w", "--", ...paths]).catch(() => {}); // some tools write-protect their files
    await rm().catch((error) => { throw new Error(short(error)); });
  });
}
// Colima keeps Docker's files in one big file; this gives the freed part back to the Mac.
export const giveBackDockerSpace = () => attempt(run("colima", ["ssh", "--", "sudo", "fstrim", "-a"], { timeout: 120000 }), "");
