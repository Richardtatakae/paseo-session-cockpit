Session Cockpit is a Paseo plugin. It shows your agents in one sidebar list: those waiting for you
first, then those working. Without a `local-config.json` it covers every agent of every connected
host. With a `root` in that file it covers, on the computer the plugin runs on, only agents whose
working directory is the root or below; every agent of an optional second computer (`mac` in the
file) counts too. See README.md for the file.

**Cockpit sidebar view.** One flat list. "Waiting for you" lists agents that finished, need a
permission, hit an error, or sit idle. They are ordered by the grade you give them (A, B, C, then
ungraded) and, within a grade, longest waiting first. "Working" lists running agents. Each row
shows the title, the folder, a reason marker and three grade buttons. Clicking the active grade
clears it. In the desktop app and in a browser, the keys a, b and c grade the row under the mouse,
and 0 clears it. The keys do nothing while you type in a text field. Grades are stored in the
agent's metadata under the key prefix (`session-cockpit` unless `metadataPrefix` says otherwise).
The server writes the waiting time under `<prefix>.waiting` when a turn ends or a permission is
requested.

**Helpers running.** When a turn ends and the history shows that the session started background
helpers that have not all reported back, the app asks Claude Haiku (server RPC
`agent.helpers-verdict`, at most 20 calls an hour) whether the end of the last answer asks
something of the user. Only the exact answer WAIT keeps the session in "Working", marked "helpers
running", for at most 60 minutes. The verdict is stored per turn under `<prefix>.helpers`.
Questions and permission requests always win; a new turn removes the mark. While Haiku is asked,
the app already shows the session in "Working" (about a second after the turn end, unless the
answer ends with "?"); ASK, DONE or a failure move it to "Waiting" at once, and without a verdict it
falls there after 15 seconds.

**`show` tool for agents.** Agents under the root get an MCP tool, `show` (server name
`session-cockpit`). It puts a web page, a localhost app or a file (PDF, image, HTML and similar)
into the browser pane of the desktop app. Files must be regular files inside the root (without a
root: inside the home folder), and no path segment may start with a dot. The check runs before and
after resolving symlinks. Each file is served under a random link from a small server on
`127.0.0.1:6791`. If no desktop app confirms within a few seconds, the agent gets the plain link
instead.

**Easy output and asset detection (server half).** After every completed turn of an agent under
the root (same filter as the waiting time), the server reads that turn once (`timeline.refetch`,
projected) and makes "pending pages"; it never opens anything itself and writes nothing to the
agent. (a) Easy output: when the agent's metadata has `<prefix>.easy: true` (its own top-level key,
`EASY_KEY`), all assistant text of the turn becomes one readable HTML page (`shared/easy-page.ts`:
answer escaped, links only http(s), no script, light/dark, 46rem wide, warnings, checkpoint lines
and questions in a tinted box). Answers under 5 non-empty lines stay chat only. The page lives in
memory on `127.0.0.1:6791/p/<token>` (at most 40 pages, 2 MB each, 24 hours; strict
Content-Security-Policy). (b) Assets, always on: HTML, PDF and image files the turn wrote or edited
(Markdown only when the final answer names it), under the same file rules as `show`, plus such
files a shell command made (named by path in the final answer and changed since the turn began, or
in the last 15 minutes when the start is unknown), plus `localhost`/`127.0.0.1` links in the final
answer. The one named last wins; the others are counted. No model is called for any of this.
`server/turn-pages.ts` imports only node and `shared/easy-page.ts`; the caller passes the easy
switch as `easy`. Start notice (`server/start-notice.ts`): agents under the root that open in the
foreground get four lines appended to their instructions (pages open by themselves; `show` for a
started site; never for other sessions).

**Pending-page contract** (`shared/contracts.ts`): records `{ id, agentId, workspaceId, kind:
"easy" | "asset" | "show", url, title, extraCount, createdAt }`, at most one per agent and kind
(newer replaces older), kept 24 hours. Subscription `pages.pending` sends live `added` / `removed`
events; RPC `pages.list` (`{ agentId? }`) gives the current records; RPC `pages.done` (`{ ids,
opened, error? }`) removes them for every app. The app opens a record only while that agent is on
screen. Once an app subscribes to `pages.pending`, the `show` tool also goes this way (kind
"show"): the agent hears "shown" if an app reports it opened within 6 seconds, else that the page
waits for the user. With no such app, `show` uses the direct `show.open` path.

**Easy output (app half).** The app keeps the pending records of this server (`pages.pending` plus
`pages.list` when ready, after a reconnect, every minute and when the window comes back). With a
second computer and a `helperUrl` in the config, it also reads that computer's records (`GET
/pages` on its helper add-on, every 3 s while the window is shown, desktop app only). A record of
this server opens only while its own agent is on screen in the desktop app: easy page first, then
the asset, then a `show` page, through the "show" screen (which has `navigation.openBrowser`),
then `pages.done`. Pages of other sessions wait and show as "N new" on their Cockpit row; nothing
jumps, no sound. Pages of the second computer only feed the markers on its rows. "On screen" comes
from the focused composer (`client.composers({ focused: true })`, works with the sidebar
collapsed) and the Cockpit view's active agent while the view is mounted; when both speak and
disagree, nothing opens. The gate is pure (`client/easy-gate.ts`). Switch: `/easy-output` (on),
`/easy-output on|off`, and a pill "Easy output on/off" in the composer of each session under the
root on this server; both write only `EASY_KEY`, call no model and the command never reaches the
agent.

**Scratch note per chat.** One Markdown file per chat on this server, `<root>/session-notes/
<agentId>.md` (without a root: `<state folder>/session-notes/`), read and written by the app only
through the RPCs `notes.load`, `notes.save`, `notes.history` and `notes.restore` (`shared/notes.ts`,
`server/session-notes.ts`). Saves come about 1 s after typing stops and are atomic (temp file, then
rename). Earlier versions go to `session-notes/history/<agentId>/<UTC time>.md`: the replaced text
at most every 10 minutes, before a save that drops more than half the text, the disk version when
it changed since the app loaded it (then the text on screen is saved too and the panel says so),
and the text on screen before a restore; the last 30 per note are kept. A note changed elsewhere
reloads in the panel only while nothing is unsaved and nobody has typed for 2 s. The panel
("Note", a workspace panel) shows the note of the chat on screen and follows chat switches
(`client/notes-model.ts`, `notes-panel.tsx`, `notes-runtime.ts`). In an app with the workspace
layout API (0.19) the note is open or closed, one state for all chats, kept in the app's local
storage (`notes-mode.ts`, one value per device, open by default). Open: it sits left of the chat on
screen at 0.2 of the row (`notes-keeper.ts`, checked every 0.7 s), opened in the background without
taking the focus, for sessions under the root on this server only (not on phones). Closed: no note
pane at all. Switched by the "Note" button right of the gear in the top row of the Cockpit view
(filled while open), the × in the note's top line, and the command "Note: show or hide"
(`notes-toggle.ts`); closing the tab by hand also means closed. In a 0.18 app the button and the
command open the note in the file panel. The same sessions that get the start notice get one line
naming their note and saying to read it only when the user asks and write only when told to; this
runs on every open, also when a stopped session resumes.

**Per-install config.** `server/local-config-file.ts` reads `local-config.json` (path in
`SESSION_COCKPIT_CONFIG`, else the plugin folder Paseo runs, else `<Paseo home>/session-cockpit/`).
The server keeps the server-only fields (state folder, program paths, settings link) and hands the
rest to the app through the RPC `config.get` (`shared/local-config.ts`). The app keeps the last
answer in local storage (`client/config-store.ts`); the Cockpit view and the "New session" screen
show "Loading…" until it is known.
