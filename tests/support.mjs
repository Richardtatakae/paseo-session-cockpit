// Shared test setup. The tests bundle TypeScript with esbuild and run the result in plain node.
// esbuild and the packages the code imports (zod, the Paseo plugin SDK) are taken from, in order:
//   1. the folder in SESSION_COCKPIT_NODE_MODULES,
//   2. this project's node_modules (after `npm install`),
//   3. the node_modules of a globally installed Paseo CLI (@getpaseo/cli), which ships both.
// When none has them, the test file says so and ends without failing.
//
// The per-install config (shared/local-config.ts and shared/keys.ts) is bundled once on its own and
// every test bundle imports that one copy, so a test can set the config for all of its modules.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function hasPackages(dir) {
  return (
    fs.existsSync(path.join(dir, "esbuild", "package.json")) &&
    fs.existsSync(path.join(dir, "zod", "package.json")) &&
    fs.existsSync(path.join(dir, "@getpaseo", "plugin", "package.json"))
  );
}

function globalPaseoModules() {
  try {
    const root = execFileSync("npm", ["root", "-g"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return root ? path.join(root, "@getpaseo", "cli", "node_modules") : null;
  } catch {
    return null;
  }
}

export function findModules() {
  const candidates = [process.env.SESSION_COCKPIT_NODE_MODULES, path.join(projectDir, "node_modules"), globalPaseoModules()];
  return candidates.find((dir) => dir && hasPackages(dir)) ?? null;
}

const modules = findModules();
if (!modules) {
  console.log(
    "# skipped " + path.basename(process.argv[1] ?? "test") +
      ": esbuild, zod and @getpaseo/plugin not found (run npm install, or set SESSION_COCKPIT_NODE_MODULES)",
  );
  process.exit(0);
}

export const cli = modules;
// The installed Paseo CLI's own packages (some tests read Paseo's server code), or null.
export const paseoModules = globalPaseoModules();
export const esbuild = createRequire(path.join(modules, "noop.js"))("esbuild");

// The one shared copy of the config modules.
const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "sc-config-"));
const configFile = path.join(configDir, "local-config.mjs");
await esbuild.build({
  stdin: {
    contents: 'export * from "./shared/local-config.ts";\nexport * from "./shared/keys.ts";\n',
    resolveDir: projectDir,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "node",
  outfile: configFile,
  logLevel: "silent",
});
const configUrl = pathToFileURL(configFile).href;

// esbuild plugin: imports of shared/local-config and shared/keys go to the shared copy.
export const sharedConfig = {
  name: "shared-config",
  setup(build) {
    build.onResolve({ filter: /(^|\/)(local-config|keys)(\.ts)?$/ }, (args) => {
      const target = path.resolve(args.resolveDir, args.path);
      const sharedDir = path.join(projectDir, "shared");
      const base = target.replace(/\.ts$/, "");
      if (base === path.join(sharedDir, "local-config") || base === path.join(sharedDir, "keys")) {
        return { path: configUrl, external: true };
      }
      return undefined;
    });
  },
};

export const config = await import(configUrl);

// A neutral setup with a root folder and a second computer, as most tests need.
export const TEST_CONFIG = Object.freeze({
  root: "/srv/alex/work",
  home: "/srv/alex",
  serverId: "host_server_1",
  metadataPrefix: "session-cockpit",
  mac: { serverId: "host_mac_1", home: "/mac/alex", helperUrl: "http://127.0.0.1:6792", helperHeader: "X-Session-Cockpit" },
});

export function useTestConfig(overrides = {}) {
  return config.setLocalConfig({ ...TEST_CONFIG, ...overrides });
}

useTestConfig();

// A category list like one a user builds in the settings (the shipped default is General only).
export const SAMPLE_CATEGORIES = Object.freeze([
  { id: "client-a", name: "Client A", rules: ["clients/client-a"] },
  { id: "client-b", name: "Client B", rules: ["clients/client-b", "clients/client-b-tools"] },
  { id: "side-project", name: "side-project", rules: ["side-project"] },
  { id: "cockpit", name: "Cockpit", rules: ["projects/session-cockpit"] },
  { id: "notes-vault", name: "Notes Vault", rules: ["/mac/alex/Library/Mobile Documents/iCloud~md~obsidian/Documents/Notes Vault"] },
  { id: "journal", name: "Journal", rules: ["journal"] },
  { id: "general", name: "General", rules: [] },
]);

export function sampleCategories() {
  return SAMPLE_CATEGORIES.map((item) => ({ ...item, rules: [...item.rules] }));
}
