import type { PluginHookAgent, PluginServerContext } from "@getpaseo/plugin/server";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFolderCache } from "./server/folders";
import { createPane } from "./server/pane";
import { execRun, renameAgent, setPaseoBin } from "./server/rename";
import { createQuestionTracker, isQuestionRequest, writeHookMetadata } from "./server/park";
import { ensureSettingsLink } from "./server/settings-link";
import { createSettingsStore } from "./server/settings-store";
import { claudeRunner, createShortTitler, setShortTitleSetup } from "./server/short-title";
import { createHelperJudge } from "./server/helpers-verdict";
import { createPendingPages } from "./server/pending-pages";
import { createShowCore, type ShowCaller } from "./server/show-core";
import { withStartNotice } from "./server/start-notice";
import { createNoteStore } from "./server/session-notes";
import { loadNoteRpc, noteHistoryRpc, restoreNoteRpc, saveNoteRpc, withNoteHint } from "./shared/notes";
import { handleTurnPages, type TurnEntryLike } from "./server/turn-pages";
import { loadServerConfig } from "./server/local-config-file";
import { setLocalConfig } from "./shared/local-config";
import {
  PENDING_TTL_MS,
  categoryPickRpc,
  donePendingPagesRpc,
  getConfigRpc,
  getSettingsRpc,
  helpersVerdictRpc,
  isEasyOn,
  isUnderRoot,
  listFoldersRpc,
  listPendingPagesRpc,
  pendingPagesSubscription,
  renameAgentRpc,
  setSettingsRpc,
  shortTitleRpc,
  showAckRpc,
  showOpenSubscription,
} from "./shared/contracts";

const PORT = 6791;
const HOST = "127.0.0.1";
const MCP_NAME = "session-cockpit";
// Providers whose sessions accept MCP servers. Anything else would fail to open.
const MCP_PROVIDERS = new Set(["claude", "codex", "opencode"]);
// While true, the tool and the waiting timestamps apply only to agents carrying this label.
const TEST_ONLY = false;
const TEST_LABEL = "session-cockpit/test";

function log(message: string) {
  console.log("[session-cockpit] " + message);
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

// This daemon's id, so the app can tell which connected host the folder list belongs to.
function readServerId(): string | null {
  try {
    const home = process.env.PASEO_HOME || path.join(os.homedir(), ".paseo");
    const value = fs.readFileSync(path.join(home, "server-id"), "utf8").trim();
    return /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

export default function contribute(server: PluginServerContext) {
  // Per-install settings from the optional local-config.json (see server/local-config-file.ts).
  const config = loadServerConfig();
  const serverId = readServerId();
  const clientConfig = setLocalConfig({ ...config.client, serverId });
  setPaseoBin(config.paseoBin);
  setShortTitleSetup({ claudeBin: config.claudeBin, cwd: path.join(config.stateDir, "shortname") });
  if (config.error) log("local-config.json ignored (" + config.file + "): " + config.error);
  log(
    (config.file && !config.error ? "config from " + config.file : "no local-config.json, defaults") +
      "; root " + (clientConfig.root ?? "none (all folders)") +
      "; second computer " + (clientConfig.mac ? "set" : "none") +
      "; state in " + config.stateDir,
  );
  server.handle(getConfigRpc, () => ({ ...clientConfig }));

  const pane = createPane({ ackTimeoutMs: 6000, log });
  // B2: pages waiting for the user (easy output, assets, `show`). Opened by the app only while
  // that agent is on screen; see `pendingPagesSubscription` in shared/contracts.ts.
  const pending = createPendingPages({ ttlMs: PENDING_TTL_MS, maxTotal: 200, log });
  const testAgents = new Set<string>();
  let closed = false;

  const core = createShowCore({
    root: config.fileRoot,
    stateFile: path.join(config.stateDir, "show-state.json"),
    host: HOST,
    port: PORT,
    log,
    onShow: async (target: string, caller: ShowCaller) => {
      const resolved = await core.resolve(target, caller.cwd);
      if (!resolved.ok) {
        log("show refused for agent " + caller.agentId + ": " + resolved.error);
        return { text: "Could not show " + target + ": " + resolved.error, isError: true };
      }
      const url =
        resolved.kind === "url" ? resolved.url : await core.register(resolved.realpath, caller.agentId);
      // An app that knows pending pages opens it only while this agent is on screen.
      if (pending.subscriberCount() > 0) {
        const record = pending.publish({
          agentId: caller.agentId,
          workspaceId: caller.workspaceId,
          kind: "show",
          url,
          title: resolved.kind === "url" ? url : path.basename(resolved.realpath),
          extraCount: 0,
        });
        const shown = await pending.waitOpened(record.id, 6000);
        log("show " + (shown ? "opened" : "pending") + " for agent " + caller.agentId);
        return {
          text: shown
            ? "Shown in the user's pane: " + url
            : "Ready for the user's pane; it opens when they look at this session. Link: " + url,
          isError: false,
        };
      }
      // Older app without pending pages: the previous direct open.
      const opened = await pane.show(url, caller.workspaceId, caller.agentId);
      log("show " + (opened ? "opened" : "link only") + " for agent " + caller.agentId);
      return {
        text: opened
          ? "Shown in the user's pane: " + url
          : "Could not open the pane automatically; link: " + url,
        isError: false,
      };
    },
  });

  // Listen with a few retries: during a reload the old instance may still hold the port.
  const listening: Promise<boolean> = (async () => {
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      if (closed) return false;
      try {
        await core.listen();
        log("show server listening on " + core.baseUrl);
        return true;
      } catch (error) {
        const code = (error as { code?: string }).code;
        log("listen attempt " + attempt + " failed: " + (code ?? errorText(error)));
        if (code !== "EADDRINUSE") return false;
        await new Promise((resolve) => setTimeout(resolve, 600));
      }
    }
    return false;
  })();

  server.handle(showOpenSubscription, (_input, { push, signal }) => {
    pane.subscribe(push, signal);
  });

  server.handle(showAckRpc, ({ id, opened, error }) => {
    if (error) log("pane open failed in the app: " + error);
    return { ok: pane.ack(id, opened) };
  });

  server.handle(pendingPagesSubscription, (_input, { push, signal }) => {
    pending.subscribe(push, signal);
  });
  server.handle(listPendingPagesRpc, ({ agentId }) => ({ records: pending.list(agentId) }));
  server.handle(donePendingPagesRpc, ({ ids, opened, error }) => {
    if (error) log("pending page open failed in the app: " + error.slice(0, 160));
    return { ok: true, removed: pending.done(ids, opened) };
  });

  // The launcher's folder search: folders under the root (else the home), cached for two minutes.
  const folders = createFolderCache({ root: config.fileRoot });
  server.handle(listFoldersRpc, async ({ refresh }) => {
    try {
      const list = await folders.get(refresh === true);
      return { serverId, root: config.fileRoot, ...list };
    } catch (error) {
      log("folder list failed: " + errorText(error));
      throw error;
    }
  });

  // Cockpit settings (look and behaviour): one file on this server for every device.
  const settings = createSettingsStore({ file: path.join(config.stateDir, "cockpit-settings.json"), log });
  server.handle(getSettingsRpc, () => settings.load());
  server.handle(setSettingsRpc, async (patch) => {
    try {
      const saved = await settings.update(patch);
      return { ok: true, settings: saved };
    } catch (error) {
      log("settings save failed: " + errorText(error));
      return { ok: false, settings: await settings.load(), error: errorText(error) };
    }
  });

  server.handle(renameAgentRpc, async ({ agentId, title }, { paseo }) => {
    try {
      const result = await renameAgent(
        {
          fetchAgent: async (id) => {
            const fetched = await paseo.agents.ref(id).refresh();
            return fetched ? { id: fetched.agent.id, cwd: fetched.agent.cwd ?? null } : null;
          },
          run: execRun,
        },
        agentId,
        title,
      );
      log(result.ok ? "renamed agent " + agentId : "rename refused for agent " + agentId + ": " + result.error);
      return result;
    } catch (error) {
      log("rename failed for agent " + agentId + ": " + errorText(error));
      return { ok: false, error: errorText(error) };
    }
  });

  // N1: a short label for a session name, made by Claude Haiku. Text in, text out; no agent is
  // read or changed here (the app renames through the usual paths). One call at a time, at most
  // 30 an hour.
  // N4: the input is the session's first exchange (and for the one update the latest exchange
  // and the current name). Only lengths, timings and outcomes are logged, never the text.
  const shortTitles = createShortTitler({ run: claudeRunner(), log });
  server.handle(shortTitleRpc, async (input) => {
    const started = Date.now();
    const first = input.first ?? input.text ?? "";
    const sizes = "first " + first.length + ", answer " + (input.answer ?? "").length;
    if (input.current !== undefined && input.latest !== undefined) {
      const result = await shortTitles.update({
        first,
        latest: input.latest,
        latestAnswer: input.latestAnswer,
        current: input.current,
      });
      log(
        (result.ok ? "short name update: " + (result.keep ? "kept" : "new label") : "short name update refused: " + result.error) +
          " in " + (Date.now() - started) + " ms (first " + first.length + ", latest " + input.latest.length +
          ", answer " + (input.latestAnswer ?? "").length + ")",
      );
      return result;
    }
    const result = await shortTitles.make({ first, answer: input.answer });
    log(
      (result.ok ? "short name made" : "short name refused: " + result.error) +
        " in " + (Date.now() - started) + " ms (" + sizes + ")",
    );
    return result;
  });

  // K2: which category fits a session name. Same call, queue and hourly limit as short names. The
  // session name is not logged.
  server.handle(categoryPickRpc, async ({ name, categories, fallback }) => {
    const started = Date.now();
    const result = await shortTitles.pickCategory(name, categories, fallback);
    log(
      result.ok
        ? "category " + (result.name === null ? "answer not in the list" : "picked") + " in " + (Date.now() - started) + " ms"
        : "category refused: " + result.error,
    );
    return result;
  });

  // W1: after a turn of a session whose background helpers may still run, the app sends the end of
  // the last answer; Haiku says ASK, WAIT or DONE. Same locked-down call as short names, own queue
  // and own limit (20 an hour). Only lengths, timings and the outcome are logged, never the text.
  const helperJudge = createHelperJudge({ run: claudeRunner(), log });
  server.handle(helpersVerdictRpc, async ({ answer, launched, reported }) => {
    const started = Date.now();
    const result = await helperJudge.judge({ answer, launched, reported });
    log(
      (result.ok ? "helper check: " + result.verdict : "helper check refused: " + result.error) +
        " in " + (Date.now() - started) + " ms (answer " + answer.length + ", helpers " + launched + "/" + reported + ")",
    );
    return result;
  });

  // Opt-in ("settingsLink" in local-config.json, needs a root): Claude Code reads project settings
  // only from the start folder, so link <root>/.claude/settings.json into new Claude sessions below
  // the root that have none. Never blocks session start.
  const linkRoot = config.settingsLink ? clientConfig.root : null;
  const linkLog = config.settingsLinkLog;
  if (linkRoot) {
    server.addHook("agent.create.before", async ({ request }) => {
      const agentConfig = request.config;
      try {
        const result = ensureSettingsLink({
          root: linkRoot,
          provider: agentConfig.provider,
          cwd: agentConfig.cwd,
          onCreated: (link) => {
            if (linkLog) {
              try {
                fs.appendFileSync(linkLog, new Date().toISOString() + " " + link + "\n");
              } catch (error) {
                console.error("[session-cockpit] settings link log write failed: " + errorText(error));
              }
            }
            log("linked settings: " + link);
          },
        });
        if (result.status === "skipped" && agentConfig.provider === "claude" && isUnderRoot(agentConfig.cwd)) {
          log("settings link skipped for " + agentConfig.cwd + ": " + result.reason);
        }
      } catch (error) {
        console.error("[session-cockpit] settings link failed: " + errorText(error));
      }
    });
  }

  server.addHook("agent.open.before", async ({ request }) => {
    const ours = Object.prototype.hasOwnProperty.call(request.mcpServers, MCP_NAME);
    const wanted =
      isUnderRoot(request.cwd) &&
      MCP_PROVIDERS.has(request.provider) &&
      (!TEST_ONLY || request.labels[TEST_LABEL] === "true");
    if (TEST_ONLY && wanted) testAgents.add(request.agentId);
    // B2b (E5): the user's foreground agents learn that pages reach the user by themselves. Only while the
    // page server runs (asset detection and `show` need it). Other agents are never touched.
    const usersForeground =
      isUnderRoot(request.cwd) && !request.background && (!TEST_ONLY || request.labels[TEST_LABEL] === "true");
    const withNotice =
      usersForeground && (await listening) ? withStartNotice(request.appendSystemPrompt) : request.appendSystemPrompt;
    // N3: the same sessions learn where their scratch note is (not read unless the user asks). Does not
    // wait for the page server. Runs on every open, so also when a stopped session is resumed.
    const notice = usersForeground
      ? { appendSystemPrompt: withNoteHint(withNotice, request.agentId, config.notesDir) }
      : {};
    if (!wanted || !(await listening)) {
      if (!ours) return "appendSystemPrompt" in notice ? { ...request, ...notice } : undefined;
      const { [MCP_NAME]: _removed, ...rest } = request.mcpServers;
      return { ...request, ...notice, mcpServers: rest };
    }
    const caller: ShowCaller = {
      agentId: request.agentId,
      workspaceId: request.workspaceId ?? "",
      cwd: request.cwd,
    };
    return {
      ...request,
      ...notice,
      mcpServers: {
        ...request.mcpServers,
        [MCP_NAME]: {
          type: "http",
          url: core.mcpUrl(caller),
          headers: { Authorization: "Bearer " + core.mcpToken(caller) },
          alwaysLoad: true,
        },
      },
    };
  });

  // N1: one scratch note per chat, written by the app's note panel (see server/session-notes.ts).
  const notes = createNoteStore({ dir: config.notesDir, log });
  server.handle(loadNoteRpc, ({ agentId }) => notes.load(agentId));
  server.handle(saveNoteRpc, ({ agentId, text, baseRevision }) => notes.save(agentId, text, baseRevision));
  server.handle(noteHistoryRpc, async ({ agentId }) => ({ versions: await notes.history(agentId) }));
  server.handle(restoreNoteRpc, ({ agentId, versionId, currentText }) => notes.restore(agentId, versionId, currentText));

  const questions = createQuestionTracker();

  function tracksWaiting(agent: PluginHookAgent) {
    if (agent.background || !isUnderRoot(agent.cwd)) return false;
    return !TEST_ONLY || testAgents.has(agent.id);
  }

  // L9: a parked session goes back to "Waiting for you" with its next answer, and at once when
  // it asks for a permission. One write per hook: the waiting stamp for tracked agents plus the
  // removal of the park key, only for agents inside the root (see server/park.ts).
  server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
    const reason = outcome.kind === "failed" ? "error" : "finished";
    void writeHookMetadata(
      paseo,
      agent,
      { why: "turn ended", waiting: tracksWaiting(agent) ? { since: new Date().toISOString(), reason } : null },
      log,
    );
    // B2: easy output (agents with the switch on) and asset detection (all of the user's agents).
    // Read-only towards the agent: nothing is written to it and nothing is opened here.
    if (outcome.kind !== "completed" || !tracksWaiting(agent)) return;
    void (async () => {
      if (!(await listening)) return;
      await handleTurnPages(
        {
          readTurn: async (agentId) => {
            const page = await paseo.agents
              .ref(agentId)
              .timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true, projection: "projected" });
            return (page?.entries ?? []) as unknown as readonly TurnEntryLike[];
          },
          resolve: (target, cwd) => core.resolve(target, cwd),
          register: (realpath, agentId) => core.register(realpath, agentId),
          registerPage: (html, agentId) => core.registerPage(html, agentId),
          publish: (record) => void pending.publish(record),
          log,
          sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          now: () => new Date(),
          ownPort: PORT,
          root: core.realRoot,
          stat: (realpath) => fs.promises.stat(realpath),
        },
        { id: agent.id, cwd: agent.cwd, workspaceId: agent.workspaceId, title: agent.title, easy: isEasyOn(agent.metadata) },
        turnId,
      );
    })().catch((error) => log("turn pages failed for agent " + agent.id + ": " + errorText(error)));
  });

  // Q1: a question (request kind "question") is also marked under QUESTION_KEY, so the app puts
  // the session into "Waiting for you"; the mark goes when it is answered (see server/park.ts).
  server.addHook("agent.permission.before", async ({ agent, request }, { paseo }) => {
    const now = new Date().toISOString();
    const isQuestion = isQuestionRequest(request);
    void writeHookMetadata(
      paseo,
      agent,
      {
        why: isQuestion ? "question asked" : "permission asked",
        waiting: tracksWaiting(agent) ? { since: now, reason: isQuestion ? "question" : "permission" } : null,
        question: isQuestion ? questions.patch(agent, { asked: request.id, at: now }) : undefined,
      },
      log,
    );
  });

  server.addHook("agent.permission.after", async ({ agent, requestId }, { paseo }) => {
    void writeHookMetadata(
      paseo,
      agent,
      { why: "question answered", waiting: null, unpark: false, question: questions.patch(agent, { answered: requestId }) },
      log,
    );
  });

  // A new turn or a closed session leaves no question open; clears a mark a missed answer left.
  // W1: it also ends "helpers running" (the app judges the next turn end afresh).
  server.addHook("agent.turn.before", async ({ agent }, { paseo }) => {
    void writeHookMetadata(
      paseo,
      agent,
      {
        why: "turn started",
        waiting: null,
        unpark: false,
        question: questions.patch(agent, { reset: true }),
        clearHelpers: true,
      },
      log,
    );
  });

  server.addHook("agent.close.after", async ({ agent }, { paseo }) => {
    void writeHookMetadata(
      paseo,
      agent,
      {
        why: "session closed",
        waiting: null,
        unpark: false,
        question: questions.patch(agent, { reset: true }),
        clearHelpers: true,
      },
      log,
    );
  });

  log("started (test-only gate " + (TEST_ONLY ? "on" : "off") + ")");

  return async () => {
    closed = true;
    pane.close();
    pending.close();
    await core.close();
    log("stopped, show server closed");
  };
}
