// The existing macOS icon already contains PNG-encoded sizes suitable for ICO.
import fs from "node:fs";
const source = fs.readFileSync("scripts/macos/TablePilot.icns");
const icons = new Map();
for (let i = 8; i < source.length;) {
  const size = source.readUInt32BE(i + 4);
  if (size < 8 || i + size > source.length) throw Error("Invalid ICNS block");
  const data = source.subarray(i + 8, i + size);
  if (data.readUInt32BE(0) === 0x89504e47 && data.readUInt32BE(16) <= 256)
    icons.set(data.readUInt32BE(16), data);
  i += size;
}
if (!icons.has(32) || !icons.has(256)) throw Error("Missing icon sizes");
const header = Buffer.alloc(6 + 16 * icons.size);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(icons.size, 4);
let offset = header.length,
  i = 6;
for (const [width, data] of icons) {
  header[i] = header[i + 1] = width % 256;
  header.writeUInt16LE(1, i + 4);
  header.writeUInt16LE(32, i + 6);
  header.writeUInt32LE(data.length, i + 8);
  header.writeUInt32LE(offset, i + 12);
  offset += data.length;
  i += 16;
}
fs.writeFileSync(
  "build/windows/TablePilot.ico",
  Buffer.concat([header, ...icons.values()]),
);
