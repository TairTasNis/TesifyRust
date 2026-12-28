import { readFileSync } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
const [app, version, path, helper] = process.argv.slice(2);
const token = process.env.ILVE_PUBLISH?.trim();
if (!token || !version || !/^[a-z0-9-]+$/.test(app))
  throw Error("Missing publishing parameters");
const root = "projects/ilvestudio/databases/(default)/documents";
const build = randomUUID(),
  files = [];
const str = (stringValue) => ({ stringValue });
const write = (path, fields) => ({
  update: { name: root + "/" + path, fields },
});
async function commit(writes) {
  const body = JSON.stringify({
    writes: [
      write("proofs/" + app, { token: str(token), nonce: str(randomUUID()) }),
      ...writes,
    ],
  });
  const res = await fetch(
    "https://firestore.googleapis.com/v1/" + root + ":commit",
    { method: "POST", body, headers: { "Content-Type": "application/json" } },
  );
  if (!res.ok)
    throw Error(
      "Firestore " + res.status + " " + (await res.json()).error.status,
    );
}
async function upload(file, kind) {
  const bytes = readFileSync(file),
    size = 768 * 1024;
  const sha = createHash("sha256").update(bytes).digest("hex");
  let batch = [],
    parts = 0;
  for (let i = 0; i < bytes.length; i += size) {
    batch.push(
      write(
        "releases/" +
          app +
          "/builds/" +
          build +
          "/chunks/" +
          kind +
          "-" +
          parts++,
        {
          data: { bytesValue: bytes.subarray(i, i + size).toString("base64") },
        },
      ),
    );
    if (batch.length === 6 || i + size >= bytes.length) {
      await commit(batch);
      batch = [];
    }
  }
  files.push({
    mapValue: {
      fields: {
        kind: str(kind),
        sha: str(sha),
        parts: { integerValue: String(parts) },
        size: { integerValue: String(bytes.length) },
      },
    },
  });
  console.log(kind, bytes.length, sha);
}
await upload(path, "exe");
if (helper) await upload(helper, "tool");
await commit([
  write("releases/" + app, {
    build: str(build),
    version: str(version),
    date: { timestampValue: new Date().toISOString() },
    files: { arrayValue: { values: files } },
  }),
]);
console.log("Published", app, version, build);
