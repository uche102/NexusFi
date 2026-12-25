import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { brotliDecompressSync } from "node:zlib";
import chromium from "@sparticuz/chromium";
import type { Page } from "puppeteer-core";

const requirePackage = createRequire(import.meta.url);

export async function browserOptions() {
  if (process.env.CHROME_BIN) return { executablePath: process.env.CHROME_BIN, args: ["--no-sandbox", "--disable-dev-shm-usage"], env: process.env };
  if (process.platform !== "linux") throw new Error("Set CHROME_BIN to a local Chrome/Chromium executable outside Linux");
  const executablePath = await chromium.executablePath();
  const linked = spawnSync("ldd", [executablePath], { encoding: "utf8" });
  const lib = join(tmpdir(), "nexusfi-chromium-libs");
  const needsLibraries = linked.error || linked.stdout?.includes("not found");
  if (needsLibraries && !existsSync(join(lib, "lib", "libnss3.so"))) {
    mkdirSync(lib, { recursive: true });
    const bundle = join(dirname(requirePackage.resolve("@sparticuz/chromium/package.json")), "bin", "al2023.tar.br");
    const extracted = spawnSync("tar", ["-xf", "-", "-C", lib], { input: brotliDecompressSync(readFileSync(bundle)) });
    if (extracted.status !== 0) throw new Error(`could not extract bundled Chromium libraries: ${extracted.stderr?.toString()}`);
  }
  return {
    executablePath,
    args: chromium.args.filter((arg) => arg !== "--disable-web-security" && arg !== "--allow-running-insecure-content"),
    env: needsLibraries ? { ...process.env, LD_LIBRARY_PATH: [join(lib, "lib"), process.env.LD_LIBRARY_PATH].filter(Boolean).join(":") } : process.env,
  };
}

export const text = async (page: Page, selector: string) => page.$eval(selector, (element) => element.textContent?.trim() ?? "");
