# Snipe ELO Slack Bot

This Slack bot stores an ELO rating for each player and updates a Slack Canvas leaderboard in a single configured channel. It also reacts to “implicit snipes” (mentions + an image attachment in the same message), supports undo, and supports manual “make up” snipes.

## Configure
Copy `.env.example` to `.env` and set:

- `SLACK_BOT_TOKEN`
- `SLACK_SIGNING_SECRET`
- `SLACK_CHANNEL_ID` (the only channel the bot will operate in)

Optional:

- `SLACK_APP_TOKEN` (Socket Mode). If set, the bot will run in Socket Mode.

## Slack slash commands

### Commands don’t show up / “nothing is generated” — is it scopes?

**No.** OAuth **scopes** control what the bot token may *do* (post messages, read history, etc.). They do **not** create or list slash commands for you.

Slack also **does not** read your Bolt `app.command(...)` handlers and auto-register commands. The composer only shows `/leaderboard`, `/removesnipe`, etc. after those commands exist **in the Slack app configuration**.

Do one of the following:

1. **Manifest (fastest):** [Create an app from a manifest](https://api.slack.com/apps?new_app=1) and paste/adapt `slack-app-manifest.example.json` (command names must match your env defaults, or edit the manifest to match `UNDO_COMMAND`, `MAKEUP_COMMAND`, etc.).
2. **Manual:** [Your app](https://api.slack.com/apps) → **Slash Commands** → **Create New Command** for each row in the table below.

**Socket Mode:** Delivery goes over the websocket; you still **must** define each slash command in the app so Slack shows it in the UI. When Slack asks for a Request URL on each command, you can use a placeholder `https://example.com/slack/events` if you rely on Socket Mode for delivery (see Slack’s current docs for your workspace).

**HTTP mode:** Set every slash command’s Request URL to your Bolt receiver, usually `https://<your-host>/slack/events`.

### Typing `/adj` and Slack shows nothing?

That is expected until the commands exist **on the same Slack app** whose **Bot User OAuth Token** you put in `SLACK_BOT_TOKEN`. Open [api.slack.com/apps](https://api.slack.com/apps) → select **that** app → **Slash Commands**. If the list is empty, Slack will not suggest `/adjustelo` or anything else from this bot.

**Sanity check:** In the channel, type `/` and scroll the list—do you see *any* command from your Snipe ELO app? If not, create at least `/adjustelo` there (see table below), **reinstall the app to the workspace** if Slack prompts you, then try again.

### Workaround: plain text commands (no `/`)

Set **`SLACK_TEXT_COMMANDS_FALLBACK=true`**. In the snipe channel you can then send **normal messages** (Slack will not treat them as slash commands):

| Plain text | Notes |
|------------|--------|
| `leaderboard` / `show_leaderboard` | Bot replies in the thread under your message. |
| `snipes` / `snipes <@user>` | Last 5 as sniper and last 5 sniped-by (defaults to you). |
| `headtohead` | Pairwise snipe counts between everyone (still on the books). |
| `poll list` / `poll check 2` / `poll Q? \| A \| B` | Same behavior as `/poll` when text fallback is on. |
| `removesnipe` | **Always works** in the snipe thread (no env flag). Slack does not run custom `/removesnipe` from thread composers—type plain `removesnipe` there. |
| `makeupsnipe <sniper> <sniped…>` | Same arguments as slash; mentions as `<@U…>`. |
| `adjustelo <user> <delta>` | Same allowlist as slash (`ADJUSTELO_ALLOWED_SLACK_USER_IDS`). |

---

Slack only treats user-facing “commands” as **slash commands** registered on your app (plain messages starting with `/` are handled by Slack’s own UI, not as normal channel text).

In [your Slack app](https://api.slack.com/apps) → **Slash Commands**, create commands whose names match your env (defaults), or use the example manifest above:

| Command | Hint text (example) |
|--------|----------------------|
| `/help` | Show a field manual for all features and command usage. |
| `/leaderboard` | Show ELO leaderboard in channel |
| `/show_leaderboard` | Same as `/leaderboard` (alias) |
| `/snipes` | Optional: `<@user>` — last 5 as shooter + last 5 times sniped (omit for yourself) |
| `/headtohead` | Head-to-head: for each pair of people, counts A→B and B→A (undone snipes excluded) |
| `/poll` | `list` / `check <n>` / `<question> \| <opt1> \| <opt2> [\| …] [\| duration]` — vote by posting only `1`, `2`, … in the poll’s thread |
| `/snipeduel` | Args: `<@opponent> <duration> <bet>` — e.g. `@user 7d 50`. Duration: `30m`, `2h`, `7d`, `1w`. Target replies in the thread with `acceptduel` or `declineduel`. |
| `/removesnipe` | Undo last snipe in this thread (works from **main channel** only; in threads use plain `removesnipe`—Slack blocks `/` commands there) |
| `/makeupsnipe` | Args: `<sniper> <sniped1> …` (mentions) |
| `/adjustelo` | Args: `<user> <delta>` (integer). **Slack:** only user IDs in `ADJUSTELO_ALLOWED_SLACK_USER_IDS` (default `U09E6EHA5R8`). |

- **Request URL** (HTTP mode): same base as Events API, usually `https://<host>/slack/events` for Bolt.
- **Socket Mode**: commands are still delivered over the socket; you must still create each slash command in the app so Slack shows them in the composer.

Override names with `SLACK_LEADERBOARD_COMMAND`, `SLACK_SHOW_LEADERBOARD_COMMAND`, `SLACK_SNIPES_COMMAND`, `SLACK_HEADTOHEAD_COMMAND`, `SLACK_HELP_COMMAND`, `SLACK_POLL_COMMAND`, `SLACK_SNIPEDUEL_COMMAND`, `UNDO_COMMAND`, `MAKEUP_COMMAND`, `ADJUSTELO_COMMAND` (with or without a leading `/` in env; the bot normalizes to `/name`).

## Slack permissions (scopes)
At minimum, your Slack app needs scopes to:

- read/receive messages in the configured channel
- post messages in that channel
- add reactions (:dart:)
- read users (optional for display names; this basic implementation uses user IDs)
- manage canvases (`canvases:read`, `canvases:write`) so it can create/update the leaderboard canvas
- upload files (`files:write`) so `/headtohead` can post the matrix image

The exact scopes depend on your Slack app type, but the bot uses:

- `chat.postMessage`
- `reactions.add`
- `files.uploadV2` (head-to-head PNG; replaces deprecated `files.upload`)
- `canvases.list`, `canvases.create`, `canvases.edit`

## How “snipes” work

An implicit snipe is detected when:

1. The message is in `SLACK_CHANNEL_ID`
2. The message includes at least one user mention (`<@U...>`)
3. The message also contains an image attachment (`files[]` with `image/*` mimetype)

When detected, the bot will:

- react to the message with `:dart:`
- update ELO ratings (sniper = message author; sniped = mentioned users)
- post a confirmation message in the message thread, including per-target ELO deltas and current ELOs
- update the live Slack Canvas leaderboard

## Undo

**In the snipe thread:** Slack’s client does not send custom slash commands from thread composers—you’ll see “not supported in threads.” Instead, send a **plain message** `removesnipe` (no `/`) in that thread. The bot posts the undo in the thread and refreshes the canvas.

**From the main channel:** **`/removesnipe`** is delivered only when invoked outside a thread; you must still target the correct thread context (Slack may not associate it with a snipe—prefer plain `removesnipe` inside the thread).

## Make up a snipe

Use **`/makeupsnipe`** with arguments: `<sniper> <sniped1> <sniped2> …` as Slack mentions (`<@U12345>`). The bot posts a short parent message in the channel and records the makeup in that message’s thread.

## Manual ELO adjust

Use **`/adjustelo`** with `<user mention> <integer delta>` (e.g. `<@U123> 50` or `<@U123> -25`). On Slack, only members listed in `ADJUSTELO_ALLOWED_SLACK_USER_IDS` may run it (comma-separated; built-in default if unset).

## Seasons

With a shared Slack + Discord pool (`SHARED_GUILD_ID`), seasons follow CMU semesters and are named like `26F` (fall), `27S` (spring) and `27M` (summer). At midnight Eastern after the last exam day, the bot saves the standings and awards to `/hof/`, resets ratings to `INITIAL_RATING`, and posts the results in the Slack snipe channel without pinging anyone. Snipe history is kept.

Dates are in `src/semesters.ts` and run through summer 2028. Add new years from the [CMU calendar](https://www.cmu.edu/hub/calendar/); until then, later semesters close on May 15, August 15 and December 20.

## Run

```bash
npm install
npm run dev
```

If you want a production build:

```bash
npm run build
npm start
```
