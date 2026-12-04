// Checks the close button rules: only sessions in the Cockpit list may be closed, the close is an
// archive on the agent's own host, a confirm is asked only while a session works, failures never
// throw, and the hover helper attaches nothing without a DOM node.
// Bundled first with the esbuild that ships with the Paseo CLI (nothing installed). Run:
//   node tests/close.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { cli, esbuild, sharedConfig, config, useTestConfig, TEST_CONFIG } from "./support.mjs";
const out = fs.mkdtempSync(path.join(os.tmpdir(), "rc-close-"));
const stubs = {
  name: "stubs",
  setup(build) {
    build.onResolve({ filter: /^react-native$/ }, (args) => ({ path: args.path, namespace: "stub" }));
    build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: 'export const Platform = { OS: "web" };', loader: "js" }));
  },
};
await esbuild.build({
  entryPoints: {
    close: new URL("../client/close.ts", import.meta.url).pathname,
    drag: new URL("../client/drag.ts", import.meta.url).pathname,
    domTitle: new URL("../client/dom-title.ts", import.meta.url).pathname,
  },
  bundle: true,
  format: "esm",
  platform: "node",
  outdir: out,
  outExtension: { ".js": ".mjs" },
  nodePaths: [cli],
  plugins: [sharedConfig, stubs],
  logLevel: "silent",
});
const load = (name) => import(pathToFileURL(path.join(out, name + ".mjs")).href);
const close = await load("close");
const drag = await load("drag");
test.after(() => fs.rmSync(out, { recursive: true, force: true }));

const SERVER = "host_server_1";
const MAC = "host_mac_1";
function agent(over = {}) {
  const hostId = over.hostId ?? SERVER;
  const id = over.id ?? "a1";
  return {
    ref: { kind: "agent", key: JSON.stringify([hostId, id]), hostId, id },
    hostId,
    id,
    background: false,
    cwd: "/srv/alex/work/clients",
    status: "idle",
    ...over,
  };
}
function fakeApi(fail = null) {
  const calls = [];
  return {
    calls,
    agents: {
      ref(reference) {
        return {
          archive: async () => {
            calls.push(reference);
            if (fail) throw new Error(fail);
            return { archivedAt: "2026-11-29T10:00:00.000Z" };
          },
        };
      },
    },
  };
}

test("close is allowed only for agents in the Cockpit list", () => {
  assert.equal(close.canClose(agent()), true);
  assert.equal(close.canClose(agent({ hostId: MAC, cwd: "/mac/alex/anything" })), true);
  assert.equal(close.canClose(agent({ cwd: "/srv/alex/other-privat" })), false);
  assert.equal(close.canClose(agent({ cwd: "/srv/alex" })), false);
  assert.equal(close.canClose(agent({ background: true })), false);
  assert.equal(close.canClose(null), false);
  assert.equal(close.canClose(undefined), false);
});

test("closeSession archives on the agent's own host, never outside the list", async () => {
  const api = fakeApi();
  assert.deepEqual(await close.closeSession(api, agent({ hostId: MAC, id: "m1", cwd: "/mac/alex/x" })), { ok: true });
  assert.equal(api.calls.length, 1);
  assert.equal(api.calls[0].hostId, MAC);
  assert.equal(api.calls[0].id, "m1");
  // Someone else's agent on the shared server: refused, no call at all.
  assert.deepEqual(await close.closeSession(api, agent({ cwd: "/srv/alex/other-shop" })), {
    ok: false,
    refused: true,
  });
  assert.deepEqual(await close.closeSession(api, null), { ok: false, refused: true });
  assert.equal(api.calls.length, 1);
});

test("a failed archive is reported, never thrown", async () => {
  const api = fakeApi("host offline");
  const result = await close.closeSession(api, agent());
  assert.deepEqual(result, { ok: false, refused: false, error: "host offline" });
  const broken = { agents: { ref() { throw new Error("no host"); } } };
  assert.deepEqual(await close.closeSession(broken, agent()), { ok: false, refused: false, error: "no host" });
});

test("confirm only while the session is running or starting", () => {
  assert.equal(close.closeNeedsConfirm(agent({ status: "running" })), true);
  assert.equal(close.closeNeedsConfirm(agent({ status: "initializing" })), true);
  assert.equal(close.closeNeedsConfirm(agent({ status: "idle" })), false);
  assert.equal(close.closeNeedsConfirm(agent({ status: "error" })), false);
  assert.equal(close.closeNeedsConfirm(agent({ status: "closed" })), false);
  assert.equal(close.closeNeedsConfirm(null), false);
});

test("row hover: nothing attached without a DOM node, enter/leave reported with one", () => {
  assert.equal(drag.attachRowHover(null, () => {}), null);
  assert.equal(drag.attachRowHover({}, () => {}), null);
  const on = new Map();
  const node = {
    addEventListener: (t, f) => on.set(t, f),
    removeEventListener: (t) => on.delete(t),
    setAttribute() {},
    removeAttribute() {},
  };
  const seen = [];
  const stop = drag.attachRowHover(node, (inside) => seen.push(inside));
  assert.equal(typeof stop, "function");
  on.get("mouseenter")();
  on.get("mouseleave")();
  assert.deepEqual(seen, [true, false]);
  stop();
  assert.equal(on.size, 0);
});

test("park button tooltip: title set on a DOM node, nothing without one", async () => {
  const domTitle = await load("domTitle");
  const attrs = {};
  domTitle.setDomTitle({ setAttribute: (k, v) => (attrs[k] = v) }, "Park (w)");
  assert.deepEqual(attrs, { title: "Park (w)" });
  domTitle.setDomTitle(null, "Park (w)");
  domTitle.setDomTitle({}, "Park (w)");
});
