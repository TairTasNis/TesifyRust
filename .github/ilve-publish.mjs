import {
  randomUUID,
  randomBytes,
  createHash,
  createCipheriv,
  createDecipheriv,
} from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
  statSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { strict as assert } from "node:assert";

const here = dirname(fileURLToPath(import.meta.url));
const [app, tag, exe, helper, apk] = process.argv.slice(2);
assert(
  ["lyrics", "tesify"].includes(app) &&
    /^[A-Za-z0-9][A-Za-z0-9._+-]{0,95}$/.test(tag),
  "Invalid product or tag",
);
const product = app === "tesify" ? "Tesify" : "LyricsViewer";
const repo = "TairTasNis/" + product + "-Releases";
const staging = mkdtempSync(join(tmpdir(), "ilve-relay-"));
const token = process.env.ILVE_PUBLISH?.trim();
const locked = existsSync("locked/locked");
if (!locked)
  assert(
    process.env.ILVE_ALLOW_OPEN === "yes",
    "Publishing without the lock requires explicit confirmation",
  );
assert(token, "Missing ILVE_PUBLISH");
const uploadKey = randomBytes(32);
const build = randomUUID();
const sha = (buf) => createHash("sha256").update(buf).digest("hex");
const root = "projects/ilvestudio/databases/(default)/documents";
const str = (stringValue) => ({ stringValue });
const int = (n) => ({ integerValue: String(n) });
const doc = (path, fields) => ({ update: { name: root + "/" + path, fields } });
async function commit(write) {
  const body = JSON.stringify({
    writes: [
      doc("proofs/" + app, { token: str(token), nonce: str(randomUUID()) }),
      write,
    ],
  });
  const r = await fetch(
    "https://firestore.googleapis.com/v1/" + root + ":commit",
    { method: "POST", headers: { "Content-Type": "application/json" }, body },
  );
  if (!r.ok)
    throw Error("Firestore " + r.status + " " + (await r.json()).error.status);
}
const assets = [];
const files = [];
function pack(kind, raw, name) {
  let buf = raw;
  const aad = Buffer.from([app, build, kind].join("/"));
  if (locked) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", uploadKey, nonce);
    cipher.setAAD(aad);
    buf = Buffer.concat([
      nonce,
      cipher.update(raw),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    name += ".locked";
  }
  const hash = sha(buf);
  const url =
    "https://github.com/" +
    repo +
    "/releases/download/" +
    encodeURIComponent(tag) +
    "/" +
    name +
    "?build=" +
    build;
  assets.push({ name, sha: hash, url, kind, rawSha: sha(raw) });
  const fields = {
    kind: str(kind),
    url: str(url),
    size: int(raw.length),
    sha: str(sha(raw)),
    wireSha: str(hash),
  };
  const split = 32 * 1024 * 1024;
  for (let pos = 0; pos < buf.length; pos += split) {
    writeFileSync(
      join(
        staging,
        "payload",
        name + "." + String(pos / split).padStart(4, "0") + ".part",
      ),
      buf.subarray(pos, pos + split),
    );
  }
  return fields;
}
function git(...args) {
  return execFileSync("git", args, { cwd: staging, stdio: "inherit" });
}
async function checkAsset(asset) {
  const cutoff = Date.now() + 480000;
  do {
    const r = await fetch(asset.url + "&check=" + Date.now(), {
      signal: AbortSignal.timeout(120000),
    });
    if (r.status === 404) {
      await wait(10000);
      continue;
    }
    if (!r.ok) throw Error("Release download " + r.status);
    const b = Buffer.from(await r.arrayBuffer());
    if (sha(b) !== asset.sha) {
      // The previous revision remains downloadable while the relay stages new files.
      console.log("Waiting for updated package", asset.name);
      await wait(10000);
      continue;
    }
    if (locked) {
      const cipher = createDecipheriv(
        "aes-256-gcm",
        uploadKey,
        b.subarray(0, 12),
      );
      cipher.setAAD(Buffer.from([app, build, asset.kind].join("/")));
      cipher.setAuthTag(b.subarray(-16));
      assert.equal(
        sha(
          Buffer.concat([cipher.update(b.subarray(12, -16)), cipher.final()]),
        ),
        asset.rawSha,
      );
    }
    console.log("Verified", asset.name, b.length);
    return;
  } while (Date.now() < cutoff);
  throw Error(
    "Timed out waiting for the GitHub release. Check " + repo + "/actions",
  );
}
try {
  mkdirSync(join(staging, "payload"));
  mkdirSync(join(staging, ".github", "workflows"), { recursive: true });
  copyFileSync(
    join(here, "relay.yml"),
    join(staging, ".github", "workflows", "publish.yml"),
  );
  const windows = readFileSync(resolve(exe));
  assert(windows.subarray(0, 2).toString() === "MZ");
  const aux = helper && helper !== "-" ? readFileSync(resolve(helper)) : null;
  if (aux) assert(aux.subarray(0, 2).toString() === "MZ");
  const win = pack(
    "exe",
    aux && locked ? Buffer.concat([windows, aux]) : windows,
    product + "-Windows-x64.exe",
  );
  win.sha = str(sha(windows));
  win.size = int(windows.length);
  files.push({ mapValue: { fields: win } });
  if (aux) {
    const fields = locked
      ? { kind: str("tool"), size: int(aux.length), sha: str(sha(aux)) }
      : pack("tool", aux, "yt-dlp.exe");
    files.push({ mapValue: { fields } });
  }
  const manifest = {
    version: str(tag),
    build: str(build),
    locked: { booleanValue: locked },
    files: { arrayValue: { values: files } },
  };
  if (apk && apk !== "-") {
    const android = readFileSync(resolve(apk));
    assert(android.subarray(0, 2).toString() === "PK");
    manifest.android = {
      mapValue: { fields: pack("apk", android, product + "-Android.apk") },
    };
  }
  const meta = {
    tag,
    title: process.env.ILVE_TITLE || tag,
    locked,
    prerelease: process.env.ILVE_PRERELEASE === "true",
    assets: assets.map(({ name, sha }) => ({ name, sha })),
  };
  writeFileSync(join(staging, "meta.json"), JSON.stringify(meta));
  if (process.env.ILVE_PENDING)
    writeFileSync(
      process.env.ILVE_PENDING,
      JSON.stringify({ manifest, assets, build }),
    );
  if (locked)
    await commit(
      doc("releases/" + app + "/builds/" + build + "/chunks/content-key", {
        data: { bytesValue: uploadKey.toString("base64") },
      }),
    );
  // Fresh orphan commit. Never copy, clone or push the private source tree.
  git("init", "--initial-branch=transfer");
  git(
    "add",
    "--force",
    "--",
    ".github/workflows/publish.yml",
    "payload",
    "meta.json",
  );
  git(
    "-c",
    "user.name=Ilve Studio",
    "-c",
    "user.email=ilve-studio@users.noreply.github.com",
    "commit",
    "-qm",
    "Stage installer packages",
  );
  const remote =
    process.env.GITHUB_ACTIONS === "true"
      ? "git@github.com:" + repo + ".git"
      : "https://github.com/" + repo + ".git";
  git("push", remote, "HEAD:refs/heads/ilve-import-" + build);
  for (const asset of assets) await checkAsset(asset);
  manifest.date = { timestampValue: new Date().toISOString() };
  if (!process.env.ILVE_PENDING) await commit(doc("releases/" + app, manifest));
  console.log("Published", repo, tag, build);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
