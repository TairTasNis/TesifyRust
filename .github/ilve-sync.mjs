import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const env = process.env;
const repo = env.GITHUB_REPOSITORY;
const tesify = repo === "TairTasNis/TesifyRust";
const context = "ilve/mirror";
const legacyTesify = "1f834a3b0703cf7425e62336d3a0b43401895ee7";
const gatedTesify = "d59448ffb16434c67424ec55e683fe065efb3c43";
const originalSetup =
  "sha256:ee36112bf3d7d7dd3c565357d0ac55b18ceb84254f6cdea03680d7cf33fb8c43";

async function api(path, body, binary = false) {
  const response = await fetch(
    "https://api.github.com/repos/" + repo + "/" + path,
    {
      headers: {
        authorization: "Bearer " + env.GH_TOKEN,
        accept: binary
          ? "application/octet-stream"
          : "application/vnd.github+json",
        "content-type": "application/json",
      },
      method: body ? "POST" : "GET",
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(180000),
    },
  );
  assert(response.ok, path + " HTTP " + response.status);
  return binary ? Buffer.from(await response.arrayBuffer()) : response.json();
}

export function latest(releases) {
  return releases
    .filter((r) => !r.draft && r.published_at)
    .sort(
      (a, b) => b.published_at.localeCompare(a.published_at) || b.id - a.id,
    )[0];
}

export function inspect(release, commit) {
  const tag = release.tag_name;
  assert(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,95}$/.test(tag), "Unsupported tag");
  assert(/^[a-f0-9]{40}$/.test(commit));
  const files = release.assets.filter(
    (a) => /\.(exe|msi|apk)$/i.test(a.name) && !/^yt-dlp\.exe$/i.test(a.name),
  );
  assert(
    files.every((a) => a.state === "uploaded" && a.size > 0),
    "Upload in progress, retry later",
  );
  const inputs = files
    .map((a) => [a.name, a.size, a.digest || a.id])
    .sort(([a], [b]) => a.localeCompare(b));
  const fingerprint = sha(JSON.stringify([release.id, tag, commit, inputs]));
  const apks = files.filter((a) => /\.apk$/i.test(a.name));
  const apk =
    apks.length < 2
      ? apks[0]
      : apks.find((a) => /universal|android\.apk$/i.test(a.name));
  assert(
    apks.length < 2 ||
      apks.filter((a) => /universal|android\.apk$/i.test(a.name)).length === 1,
    "Attach one universal APK",
  );
  const windows = files
    .filter(
      (a) =>
        /\.(exe|msi)$/i.test(a.name) && !/arm64|i[36]86|x86[-.]/i.test(a.name),
    )
    .sort(
      (a, b) =>
        b.updated_at.localeCompare(a.updated_at) ||
        Number(/^(tesify|lyrics-viewer)\.exe$/i.test(b.name)) -
          Number(/^(tesify|lyrics-viewer)\.exe$/i.test(a.name)) ||
        b.id - a.id,
    )[0];
  return { tag, commit, fingerprint, windows, apk };
}

async function snapshot() {
  const release = latest(await api("releases?per_page=100"));
  assert(release, "No published release");
  const commit = (
    await api("commits/" + encodeURIComponent("refs/tags/" + release.tag_name))
  ).sha;
  const plan = inspect(release, commit);
  const legacy = tesify && commit === legacyTesify;
  const source = legacy ? gatedTesify : commit;
  // Only accept legacy integrated tags or releases using the current publishing workflow.
  const tree = await api("git/trees/" + source + "?recursive=1");
  assert(
    !tree.truncated &&
      tree.tree.some(
        (f) =>
          f.path === ".github/ilve-sync.mjs" ||
          f.path === (tesify ? "Backend" : "src-tauri") + "/src/ilve.rs",
      ),
    "Tag predates release automation",
  );
  const locked = tree.tree.some((f) => f.path === "locked/locked");
  assert(!legacy || locked);
  if (legacy && plan.windows?.digest === originalSetup)
    plan.windows = undefined;
  return { ...plan, source, locked, release };
}

function output(name, value) {
  assert(!/[\r\n]/.test(String(value)));
  appendFileSync(env.GITHUB_OUTPUT, name + "=" + value + "\n");
}
async function download(asset) {
  assert(asset.size <= 512 * 1024 * 1024);
  const bytes = await api("releases/assets/" + asset.id, undefined, true);
  assert.equal(bytes.length, asset.size);
  if (asset.digest) assert.equal("sha256:" + sha(bytes), asset.digest);
  return bytes;
}

export function windowsBinary(asset, bytes, locked, isTesify, sevenZip = "7z") {
  const binary = isTesify ? "tesify.exe" : "lyrics-viewer.exe";
  if (
    /\.msi$|setup.*\.exe$|installer.*\.exe$/i.test(asset.name) ||
    bytes.includes("NullsoftInst")
  ) {
    // Extract only the main program to stdout. Never execute installers from attachments.
    const path = join(
      env.RUNNER_TEMP,
      "ilve-input" + (/\.msi$/i.test(asset.name) ? ".msi" : ".exe"),
    );
    writeFileSync(path, bytes);
    bytes = execFileSync(
      sevenZip,
      ["e", "-so", path, path.endsWith(".msi") ? "Path" : binary],
      { maxBuffer: 512 * 1024 * 1024, timeout: 120000 },
    );
  }
  assert(
    bytes.subarray(0, 2).toString() === "MZ" &&
      bytes.readUInt16LE(bytes.readUInt32LE(60) + 4) === 0x8664,
    "Expected Windows x64 application",
  );
  if (locked)
    assert(
      bytes.includes("/documents/tickets/") &&
        bytes.includes("currentDocument.exists=true") &&
        bytes.includes("ILVE_SHOW"),
      "Missing Ilve launch checks. Attach a protected build.",
    );
  else
    assert(
      !bytes.includes("/documents/tickets/"),
      "Attach a standalone build without the old license check.",
    );
  return bytes;
}

async function main(mode) {
  assert(tesify || repo === "TairTasNis/LyricsRenderer");
  const plan = await snapshot();
  const { tag, source, commit, fingerprint, windows, apk, release, locked } =
    plan;
  console.log("Release", tag, "revision", fingerprint);
  if (mode === "check") {
    const previous = (
      await api("commits/" + commit + "/statuses?per_page=100")
    ).find((s) => s.context === context);
    const changed =
      previous?.description !== fingerprint || previous?.state !== "success";
    console.log(changed ? "Publish packages" : "Already synchronized");
    output("changed", changed);
    output("source", source);
    output("fingerprint", fingerprint);
    return;
  }
  assert.equal(
    fingerprint,
    env.EXPECTED,
    "Release changed while publishing. Retry on the next check.",
  );
  if (mode === "recheck") return;
  if (mode === "record") {
    await api("statuses/" + commit, {
      state: "success",
      context,
      description: fingerprint,
      target_url:
        "https://github.com/" + repo + "/actions/runs/" + env.GITHUB_RUN_ID,
    });
    return;
  }
  assert.equal(mode, "prepare");
  assert.equal(locked, existsSync("locked/locked"));
  output("tag", tag);
  output("build", !windows);
  output("locked", locked);
  output("prerelease", release.prerelease);
  output("title", (release.name || tag).replace(/[\r\n]/g, " "));
  const path = join(env.RUNNER_TEMP, "ilve-app.exe");
  if (windows) {
    console.log("Using Windows asset", windows.id);
    writeFileSync(
      path,
      windowsBinary(windows, await download(windows), locked, tesify),
    );
  }
  output("exe", path);
  const android = join(env.RUNNER_TEMP, "ilve.apk");
  if (apk) writeFileSync(android, await download(apk));
  output("apk", apk ? android : "-");
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  await main(process.argv[2]);
