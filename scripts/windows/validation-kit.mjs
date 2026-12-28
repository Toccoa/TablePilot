import fs from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import "./verify.mjs";

const { version } = JSON.parse(
  fs.readFileSync("frontend/package.json", "utf8"),
);
const base = "TablePilot-" + version + "-Windows-x64";
const kit = base + "-Validation";
const setup = base + "-Setup.exe";
const hash = (path) =>
  createHash("sha256").update(fs.readFileSync(path)).digest("hex");
const staging = fs.mkdtempSync("build/windows/kit-");
try {
  const directory = staging + "/" + kit;
  fs.mkdirSync(directory);
  fs.copyFileSync("build/" + setup, directory + "/" + setup);
  for (const file of ["LICENSE", "THIRD-PARTY-NOTICES.txt"])
    fs.copyFileSync(file, directory + "/" + file);
  const manifest = {
    version,
    setupSHA256: hash(directory + "/" + setup),
    appSHA256: hash("build/windows/TablePilot.exe"),
  };
  fs.writeFileSync(directory + "/kit.json", JSON.stringify(manifest, null, 2));
  for (const [source, file] of [
    ["verify-windows.ps1", "verify-windows.ps1"],
    ["validation.txt", "README.txt"],
    ["backup-task.ps1", "backup-task.ps1"],
    ["acceptance-record.template.md", "ACCEPTANCE-RECORD.md"],
  ]) {
    const text = fs.readFileSync("scripts/windows/" + source, "utf8");
    fs.writeFileSync(
      directory + "/" + file,
      "\uFEFF" + text.replace(/\r?\n/g, "\r\n"),
    );
  }
  execFileSync("zip", ["-qr", kit + ".zip", kit], { cwd: staging });
  execFileSync("unzip", ["-tq", staging + "/" + kit + ".zip"], {
    stdio: "inherit",
  });
  fs.renameSync(staging + "/" + kit + ".zip", "build/" + kit + ".zip");
} finally {
  fs.rmSync(staging, { recursive: true, force: true });
}
