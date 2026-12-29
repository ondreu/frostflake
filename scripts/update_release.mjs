// The release server of the update checks, on this computer, with versions
// signed by the keys of scripts/update_test_builds.sh.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { manifestOf, platformOf } from "./updates_manifest.mjs";

const desktop = fileURLToPath(new URL("../apps/desktop", import.meta.url));
export const URL_BASE = "http://127.0.0.1:18461/nightly";
export const NOTES = "- Tables sort by date (#7)\n- The app updates itself";
export const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const json = (value) => Buffer.from(JSON.stringify(value));

/** `builds` has Frostflake-901 and -902 with `ending`; `name` is what the release calls the package. */
export async function openRelease({ builds, ending, name }) {
  const OLD = join(builds, `Frostflake-901${ending}`), NEW = join(builds, `Frostflake-902${ending}`);
  const key = await readFile(join(builds, "test.key.pub"), "utf8"), platform = platformOf(name);

  async function signed(file, version, secret = "test.key", as = name) {
    const folder = await mkdtemp(join(tmpdir(), "ff-release-")), copy = join(folder, as);
    await copyFile(file, copy);
    execFileSync(process.execPath, [join(desktop, "node_modules/@tauri-apps/cli/tauri.js"), "signer", "sign", "--app-version", version, copy], {
      cwd: desktop, stdio: "ignore",
      env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY_PATH: join(builds, secret), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "" },
    });
    // The manifest is made, and its signatures checked, by what makes the real one.
    const manifest = secret === "test.key" && as === name ? manifestOf({ folder, version, url: URL_BASE, key, notes: NOTES, previous: null }) : null;
    const signature = (await readFile(`${copy}.sig`, "utf8")).trim();
    await rm(folder, { recursive: true });
    return { manifest, signature };
  }

  const { manifest: good } = await signed(NEW, "0.0.902");
  const older = (await signed(OLD, "0.0.901")).manifest;
  const forged = (await signed(NEW, "0.0.902", "other.key")).signature;
  // Genuine and as new, but signed as the package of another kind of computer.
  const foreign = (await signed(NEW, "0.0.902", "test.key", name.replace("-x86_64", "-aarch64"))).signature;
  const newBytes = await readFile(NEW), oldBytes = await readFile(OLD);
  assert.ok(good.platforms[platform]);

  /** What the server has now: file name → bytes, or a function that answers. */
  const release = {
    OLD, NEW, good, older, newBytes, oldBytes, files: {}, asked: [],
    publish(manifest = good, bytes = newBytes) { release.files = { "nightly/latest.json": json(manifest), [`nightly/${name}`]: bytes }; release.asked = []; },
    /** The right version, signed by somebody else. */
    publishForged() { release.publish({ ...good, platforms: { [platform]: { ...good.platforms[platform], signature: forged } } }); },
    /** The right key and version, for another kind of computer: only the manifest says it is for this one. */
    publishForeign() { release.publish({ ...good, platforms: { [platform]: { ...good.platforms[platform], signature: foreign } } }); },
    /** The right signature, over a file that was changed on the way. */
    publishChanged() { const changed = Buffer.from(newBytes); changed[changed.length >> 1] ^= 1; release.publish(good, changed); },
    /** The older version again, announced under a number that sounds new. */
    publishRenamed() { release.publish({ ...older, version: "0.0.999" }, oldBytes); },
    /** Half of the package, and then the line is cut (or, with `silent`, nothing more comes). */
    publishHalf(silent = false) {
      release.publish();
      release.files[`nightly/${name}`] = (_, response) => {
        response.writeHead(200, { "content-length": newBytes.length });
        if (silent) response.write(newBytes.subarray(0, 1 << 20));
        else response.write(newBytes.subarray(0, newBytes.length >> 1), () => setTimeout(() => response.destroy(), 200));
      };
    },
    /** The names of the packages that were asked for. */
    fetched: () => release.asked.filter((asked) => asked.endsWith(name)),
    cut: () => server.closeAllConnections(),
    close() { server.close(); server.closeAllConnections(); },
  };
  const server = createServer((request, response) => {
    const asked = decodeURIComponent(request.url.replace(/^\//, ""));
    release.asked.push(asked);
    const file = release.files[asked];
    if (typeof file === "function") return file(request, response);
    if (file === undefined) { response.writeHead(404); return response.end(); }
    response.writeHead(200, { "content-length": file.length });
    response.end(file);
  });
  await new Promise((done, failed) => { server.once("error", failed); server.listen(18461, "127.0.0.1", done); });
  return release;
}
