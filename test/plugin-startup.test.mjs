import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { WebSocketServer } from "ws";

test("the built plugin registers with the minimum supported Stream Deck version", async (t) => {
  const manifest = JSON.parse(await readFile("manifest.json", "utf8"));
  const cwd = await mkdtemp(join(tmpdir(), "nowplaying-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await copyFile("manifest.json", join(cwd, "manifest.json"));

  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  t.after(() => server.close());
  await once(server, "listening");
  let registration;
  server.once("connection", (socket) => {
    socket.once("message", (data) => {
      registration = data.toString();
      socket.close();
    });
  });

  const info = {
    application: { version: manifest.Software.MinimumVersion },
    devices: [],
  };
  await promisify(execFile)(process.execPath, [
    resolve(manifest.CodePath),
    "-port", String(server.address().port),
    "-pluginUUID", manifest.UUID,
    "-registerEvent", "registerPlugin",
    "-info", JSON.stringify(info),
  ], { cwd, timeout: 10000 });

  assert.ok(registration, "plugin exited before registering with Stream Deck");
  assert.deepEqual(JSON.parse(registration), {
    event: "registerPlugin",
    uuid: manifest.UUID,
  });
});
