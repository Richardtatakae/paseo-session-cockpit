# Session Cockpit

A plugin for Paseo, the app for running AI coding agents. It puts all your agents into one list in
the sidebar: the ones waiting for you at the top, the ones still working below. You always
see what needs you next, without clicking through every session.

## What it does

- **One list, three bands.** "Waiting for you" holds agents that finished, need a permission, hit
  an error or sit idle. "Working" holds agents that are still busy. "Parked" holds agents you put
  aside until their next answer (key `w` or the park button). Click a band to fold it.
- **A graded queue.** Give each waiting agent a grade: A, B or C. The list orders them by grade,
  then by how long they have waited. Click the grade buttons on a row, or hover a row and press
  `a`, `b` or `c` (`0` clears the grade).
- **A right-hand pane for results.** Agents get a tool called `show`. With it, an agent can open a
  web page, an app it started on your computer, or a file (PDF, image, HTML) in the browser pane
  of the Paseo desktop app, right next to the chat. Pages and files an agent made in a turn are
  offered there too, but only open while you look at that session.
- **A launcher for new sessions.** "New session" (key `N`) lets you pick a folder from a search,
  your favourites or recent folders, and start an agent there.
- **Short names.** After a new session's first answer, the plugin can give it a short name of one
  to three words, so the list stays readable. This asks Claude Haiku through `claude -p`, so
  [Claude Code](https://docs.claude.com/en/docs/claude-code) must be installed and logged in on
  the computer that runs Paseo. You can turn it off in the settings.
- **Settings page.** The gear in the Cockpit's top row opens the settings: list layout, keyboard
  keys, categories for your folders, favourite folders and short names.
- **A note per chat.** A small Markdown note next to each chat, saved as you type.

More detail on how each part works is in [OVERVIEW.md](OVERVIEW.md).

## Requirements

- Paseo 0.18 or newer, with plugins enabled.
- For short names: Claude Code, installed and logged in.

## Install

1. Install the plugin. This downloads it and registers it with Paseo:

   ```sh
   paseo plugin install https://github.com/Richardtatakae/paseo-session-cockpit.git
   ```

   Paseo warns that plugin code runs with full rights on your computer. Only install plugins you
   trust.
2. In the Paseo app, open **Settings**, make sure plugins are enabled, and under **Sidebar** pick
   the **Cockpit** view.

That's all. Without any further setup the Cockpit shows every agent of every computer connected
to Paseo.

## Optional: `local-config.json`

You only need this file if you want to narrow things down. Copy
[`local-config.example.json`](local-config.example.json) to `local-config.json` and keep only the
lines you need. Put it in `~/.paseo/session-cockpit/local-config.json` (an update of the plugin
does not touch it there). The plugin also looks next to its own files, or wherever the environment
variable `SESSION_COCKPIT_CONFIG` points. Restart Paseo, or reload the plugin, after a change.

| Field | What it does | Without it |
|---|---|---|
| `root` | Only agents in this folder or below show up (on the computer that runs the plugin). Notes go to `<root>/session-notes`. | Every agent shows up. |
| `metadataPrefix` | The name under which grades and other marks are stored on each agent. | `session-cockpit` |
| `stateDir` | Where the plugin keeps its settings and links. | `~/.paseo/session-cockpit` |
| `settingsLink` | `true`: new Claude sessions below `root` that have no `.claude/settings.json` get a link to `<root>/.claude/settings.json`. | Off. |
| `settingsLinkLog` | A log of those links. | In `stateDir`. |
| `claudeBin`, `paseoBin` | Full paths to the `claude` and `paseo` programs, if they are not found on their own. | Searched for. |
| `mac` | A second computer connected to Paseo whose agents should all show up: its Paseo host id (`serverId`), its home folder (`home`) and, optionally, a small helper program on it (`helperUrl`, `helperHeader`) for folder search, renames and page markers there. The helper is not part of this repository. | No second computer; its options stay hidden in the settings. |

`~` at the start of a path means your home folder.

## Uninstall

```sh
paseo plugin remove session-cockpit
```

Then pick another sidebar view in the Paseo settings. To keep the plugin but switch it off, use
`paseo plugin disable session-cockpit` instead. The plugin's files in `~/.paseo/session-cockpit`
stay until you delete them.

## Development

```sh
npm install
npm run typecheck
npm test
```

## License

Apache License 2.0, see [LICENSE](LICENSE).
