'use strict';
// electron-builder afterPack hook: gives the app's main executable its own Mach-O UUID (LC_UUID).
// Every Electron app of one version ships the same prebuilt binary, so they all share one UUID, and macOS local network
// privacy uses the main executable's UUID: "If your main executable has no UUID, or shares a UUID with other programs,
// local network privacy may behave weirdly" (Apple TN3179). Here that meant the app was silently blocked from the LAN
// (EHOSTUNREACH) and never listed in Privacy & Security → Local Network. The UUID is derived from the bundle id, so it is
// unique per app and stable across versions. Runs before signing, so the signature covers the change.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const LC_UUID = 0x1b;
const MH_MAGIC_64 = 0xfeedfacf, FAT_MAGIC = 0xcafebabe;

/** Replaces LC_UUID in every Mach-O slice of buf with uuid (16 bytes). Returns how many were replaced. */
function setUuid(buf, uuid) {
  const slices = [];
  if (buf.readUInt32BE(0) === FAT_MAGIC) {
    const n = buf.readUInt32BE(4);
    for (let i = 0; i < n; i++) slices.push(buf.readUInt32BE(8 + i * 20 + 8));   // fat_arch.offset
  } else slices.push(0);
  let done = 0;
  for (const off of slices) {
    if (buf.readUInt32LE(off) !== MH_MAGIC_64) throw new Error('not a 64-bit Mach-O slice');
    const ncmds = buf.readUInt32LE(off + 16);
    let p = off + 32;
    for (let i = 0; i < ncmds; i++) {
      const cmd = buf.readUInt32LE(p), size = buf.readUInt32LE(p + 4);
      if (cmd === LC_UUID) { uuid.copy(buf, p + 8); done++; }
      p += size;
    }
  }
  return done;
}

/** A stable RFC 4122 version-5-style UUID from a name. */
function uuidFor(name) {
  const h = crypto.createHash('sha1').update('electron-main-executable:' + name).digest().subarray(0, 16);
  h[6] = (h[6] & 0x0f) | 0x50; h[8] = (h[8] & 0x3f) | 0x80;
  return h;
}

exports.default = async function afterPack(ctx) {
  if (ctx.electronPlatformName !== 'darwin') return;
  const info = ctx.packager.appInfo;
  const exe = path.join(ctx.appOutDir, `${info.productFilename}.app`, 'Contents', 'MacOS', info.productFilename);
  const buf = fs.readFileSync(exe);
  const uuid = uuidFor(info.id);
  if (setUuid(buf, uuid) < 1) throw new Error('no LC_UUID in ' + exe);
  fs.writeFileSync(exe, buf);
  console.log(`  • unique main executable UUID ${uuid.toString('hex')} for ${info.id}`);
};
exports.setUuid = setUuid;
exports.uuidFor = uuidFor;
