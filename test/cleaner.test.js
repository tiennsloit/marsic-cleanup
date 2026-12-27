import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { assertInside, clean, olderVersions, parseSize, scan } from "../cleaner.js";

const home = realpathSync(mkdtempSync(path.join(tmpdir(), "cleanup-")));
after(() => rmSync(home, { recursive: true }));
const at = (...parts) => path.join(home, ...parts);
function file(name, bytes = 10) {
  mkdirSync(path.dirname(at(name)), { recursive: true });
  writeFileSync(at(name), Buffer.alloc(bytes, 1));
}
const BIG = 51e6;

test("older versions, but never the newest", () => {
  assert.deepEqual(olderVersions(["A-1.0.9.dmg", "A-1.0.10.dmg", "A-1.0.10-arm64.dmg", "B-1.0.1.dmg", "notes-1.0.0.txt", "A.dmg"]), ["A-1.0.9.dmg"]);
});
test("Docker sizes", () => {
  assert.equal(parseSize("887MB (virtual 2.31GB)"), 887e6);
  assert.equal(parseSize("1.5GB"), 1.5e9);
  assert.equal(parseSize("0B"), 0);
});
test("refuses links, the top of the home folder and places outside it", async () => {
  file("real/inner/x");
  symlinkSync(at("real"), at("link"));
  symlinkSync("/usr/bin", at("real/outside"));
  await assertInside(at("real/inner"), home);
  for (const bad of [at("real"), home, "/usr/bin", at("link/inner"), at("real/outside"), at("real/../../x")]) await assert.rejects(assertInside(bad, home), bad);
});
test("offers and deletes only what can be rebuilt", async () => {
  file("Projects/app/package.json");
  file("Projects/app/node_modules/a/index.js", BIG);
  file("Projects/app/node_modules/a/node_modules/b/package.json");
  file("Projects/app/dist/App-1.0.1.dmg", 2e6);
  file("Projects/app/dist/App-1.0.2.dmg", 2e6);
  file("Projects/app/src/index.js", BIG);
  file("Projects/notes/target/thesis.txt", BIG); // no Cargo.toml: not a Rust build
  file("Projects/ios/build/sim1/ModuleCache.noindex/x", BIG);
  file("Projects/ios/build/sim1/info.plist");
  file("Projects/ios/build/App.ipa", BIG);
  file("Projects/kept/package.json");
  file("Projects/kept/node_modules/patched.js", BIG);
  execFileSync("git", ["init", "-q", at("Projects/kept")]);
  execFileSync("git", ["-C", at("Projects/kept"), "add", "-A"]); // in git: somebody's work
  file("Library/Caches/Homebrew/x", 2e6);
  file("Library/Developer/Xcode/iOS DeviceSupport/iPhone12,1 26.3/x", 2e6);
  file("Downloads/Tool.dmg", 2e6);
  file("Downloads/photo.jpg", 2e6);

  const items = [];
  await scan({ home, found: (item) => items.push(item) });
  const own = items.filter((item) => item.group !== "docker");
  assert.deepEqual(own.map((item) => item.name).sort(), [
    "Debugging files for iPhone12,1 26.3", "Homebrew", "Tool.dmg", "app/dist, older versions", "app/node_modules", "ios/build/sim1"]);

  for (const item of own) await clean(item, home);
  for (const gone of ["Projects/app/node_modules", "Projects/app/dist/App-1.0.1.dmg", "Projects/ios/build/sim1", "Library/Caches/Homebrew", "Downloads/Tool.dmg"]) assert.ok(!existsSync(at(gone)), gone);
  for (const kept of ["Projects/app/dist/App-1.0.2.dmg", "Projects/app/src/index.js", "Projects/ios/build/App.ipa", "Projects/kept/node_modules/patched.js",
    "Projects/notes/target/thesis.txt", "Downloads/photo.jpg"]) assert.ok(existsSync(at(kept)), kept);
});
test("a folder that changed since the scan is kept", async () => {
  file("Projects/late/node_modules/x", 10);
  const item = { action: { type: "paths", recheck: true, paths: [at("Projects/late/node_modules")] } };
  await assert.rejects(clean(item, home), /changed/); // no package.json
  assert.ok(existsSync(at("Projects/late/node_modules/x")));
});
test("asks to close a running program first", async () => {
  file("Library/Caches/x/y");
  await assert.rejects(clean({ action: { type: "paths", closed: ["launchd"], paths: [at("Library/Caches/x")] } }, home), /Close launchd/);
  assert.ok(existsSync(at("Library/Caches/x/y")));
});
