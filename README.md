<h1><picture><source media="(max-width: 600px)" srcset="assets/brand/hero-mobile.svg" /><img src="assets/brand/hero.svg" width="100%" alt="Coven Chat" /></picture></h1>

Coven Chat is a desktop app for chatting with your familiars through the Coven CLI installed
on your computer. Each familiar has one ongoing chat, and the window shows real runs as they
happen. You don't need Cave, a Cave pairing, or a separate demo build.

## Start here

[Open the Chat manual](manual/README.md) for the searchable installation guide, step-by-step tutorials, architecture diagrams and agent workflows. Run `node manual/run.mjs --serve` after installing dependencies.

<p align="center"><a href="https://github.com/OpenCoven/chat/releases"><img src="assets/brand/download.svg" width="50%" alt="Download: Desktop prereleases" /></a><a href="#first-run-setup"><img src="assets/brand/setup.svg" width="50%" alt="First chat: Set up your familiar" /></a><a href="#developer-setup"><img src="assets/brand/build.svg" width="50%" alt="Build from source: Local developer setup" /></a><a href="SECURITY.md"><img src="assets/brand/access.svg" width="50%" alt="Know your access: Read the security notes" /></a></p>

**[Download a desktop prerelease](https://github.com/OpenCoven/chat/releases)** · [First-run setup](#first-run-setup) · [Build from source](#developer-setup) · [Contribute](CONTRIBUTING.md) · [Report a problem](https://github.com/OpenCoven/chat/issues)

### Availability

Download the installers and checksums from the newest prerelease on the [Releases page](https://github.com/OpenCoven/chat/releases). From v0.1.3 or later, save your work and choose **Settings › About › Check for updates**, then **Restart to update**.

If you saw “unsupported ward_audit schema fingerprint”, keep your database, familiars and conversations in place. Choose **Update Coven** if prompted. Chat can install its own compatible CLI without replacing your terminal copy. If the error persists, finish any active work, update other apps sharing the same database and choose **Check again**. Share the version report without local paths or messages. Avoid downgrading or deleting any database files.

On Fedora, use the new AppImage directly if the old window could not open. On Ubuntu, the v0.1.10 AppImage hid the setup headings from screen readers. Use v0.1.11 or newer, or the Debian package. [AppImage accessibility issue](https://github.com/OpenCoven/chat/issues/962)

| Platform | Package | Before installing |
| --- | --- | --- |
| macOS, Apple silicon or Intel | `.dmg` for your processor | Signed and notarized |
| Windows, x64 | `.exe` or `.msi` | Both installers are Authenticode-signed and timestamped. See the release notes for installation instructions. |
| Linux, x64 | `.deb` or `.AppImage` | Unsigned. Needs glibc 2.39 or newer (Ubuntu 24.04 or later, for example), the ALSA library (`libasound2t64` on Ubuntu), and for AppImage the system Wayland client (`libwayland-client0` on Ubuntu, `libwayland-client` on Fedora), even under X11; on older systems such as Ubuntu 22.04 or Debian 12, setup can't finish |
| iPhone companion | Distributed separately through TestFlight | Requires a paired, awake Mac on the same local network or tailnet; [companion guide](docs/iphone-companion.md) |
| Browser preview | Developer UI preview only | Cannot reach Coven or run chats; use the desktop app |

This is early `0.x` software. Chat checks for updates and installs one only when you ask it to restart and update (see [Updates](#updates)). Versions through v0.1.2 can't update themselves, so install a newer one from the Releases page by hand. Check the release notes and verify your installer against that release's `SHA256SUMS`. The README describes current source; a published installer may not include changes merged after its tag.

**Access matters:** familiar chats run with full access under your desktop user account. An ordinary message can change files and run commands beyond the familiar's workspace without an approval prompt. The exception is Antigravity, which can change files but can't run commands. Declared project access does not limit the run. Read **Settings → Access** before sending work, including from a paired phone.

### Your first conversation

1. Install the desktop package for your computer, then open Coven Chat.
2. Follow **Set up Coven Chat** to install Coven and its engine if missing, sign in with a model provider, and create a familiar. Already configured? Chat opens directly. See the [full setup and recovery steps](#first-run-setup).
3. Select your familiar and send a small request such as “Say hello and tell me your name.” A real reply appears in that familiar's ongoing conversation. **Stop** cancels a running reply.
4. Try [adding project context](#referring-to-familiars-and-projects), or read [errors and connection details](#errors-and-connection-details) if the first run fails.

Coven and a configured model provider are required; Cave is not. Provider sign-in and any provider costs are separate from installing Chat.

### Build from source instead

Install the [developer toolchains](#developer-setup), then run:

```bash
coven --version
corepack pnpm install:clean
corepack pnpm app:dev
```

Chat finds a Coven CLI installed with `npm install -g @opencoven/cli` in npm's default folder (on
macOS, Linux, and Windows), in any nvm-managed Node, or under an npm prefix on your `PATH`. It also
looks in `~/.local/bin`, `~/.cargo/bin`, and your `PATH`, so a launch from Finder or the Start menu
doesn't depend on your shell setup.

<picture><source media="(max-width: 600px)" srcset="assets/brand/window-mobile.svg" /><img src="assets/brand/window.svg" width="100%" alt="" /></picture>

## The window

The desktop window opens at `/` with the familiar list, the transcript, the composer, and the
familiar inspector. Old `?demo=` links no longer select different applications, and
`VITE_DEFAULT_DEMO` and `app:build:demo` have been removed.

If Recall, Missions or Handoffs can’t load, choose **Try again** in the inspector. You can keep writing while it loads. Your draft and attachments stay in place, and a reply in progress keeps running. If Chat runs out of attempts, copy any unsent drafts you want to keep and let replies finish before reopening Chat. You’ll need to select attachments again after reopening.

The app frame stays inside the window and doesn't scroll as a whole. Conversation history, the
rails, and long drafts scroll inside their own regions, so a long reply or a short window doesn't
push the composer off the page. The conversation region can take keyboard focus, so you can scroll
it with the arrow and page keys without focusing a control inside it.

The interface follows your system's light or dark appearance. Both palettes hold all visible text
to WCAG AA contrast, checked on the rendered app in each scheme.

The window title names the familiar you're viewing, such as `Astra — Coven Chat`. When runs
have ended in other chats you haven't opened yet, the title leads with a count, so a window in the
background shows that a reply is waiting.

Every familiar's avatar stays on screen. On the wide and medium tiers, the familiar list folds
to a 60px column of avatars on the left, one round avatar per familiar. Choose an avatar to switch
to that familiar. The selected familiar's avatar has a ring, the familiar answering now has a
softly pulsing ring, and an avatar carries a dot for a finished run you haven't opened yet (red
for a failed run) or for a familiar that asks your permission (amber). Rest the pointer on the column,
or move keyboard focus into it, and the rest of the list (names, previews, search and Settings)
slides out over the panels beside it, with the avatars staying where they are. Move away, or press
**Escape**, and it folds back. If the keyboard opened it, Escape also returns you to the message
box, and a run in progress keeps going. A tap on a touch screen chooses a familiar without leaving the names open. When there
are more familiars than fit, the list fades at the end that has more to scroll to.

The **Familiars** button at the top of the list pins it open. Pinned, the list takes its own
272px column and moves the panels over instead of covering them; press it again to unpin. Chat
remembers the pin on this device, so the list is as you left it when you reopen Chat or bring a
narrow window back to full width. Its
accessible name says whether it pins or unpins, and gives the count of finished runs you haven't
opened.

On the compact tier, the closed list is a 28px full-height **Familiars** tab that opens it as a
drawer, and the closed details panel is a tab on the right with the selected familiar's name. Click
anywhere along a tab to reopen its drawer. On the wide and medium tiers the details panel opens
from the **Show inspector** button at the start of the conversation's header.

On the wide tier the details panel sits between the familiar list and the conversation, which
overlaps it by its rounded corner. On the medium tier it opens as a drawer beside the avatar column,
so the avatars stay usable while it is open. The list, the panel and their contents move on a
slower curve opening than closing; with **Reduce motion** on, they appear and disappear at once.

Replies and the composer share a responsive reading column up to 1200px wide (36% wider than the
previous 880px limit), while the app frame stays still. The window can shrink to 480×520:

- above 1100px, the avatar column and the details panel stay in the grid;
- below that, the details panel opens as a drawer beside the avatar column;
- at 760px or less, both rails become drawers that open one at a time.

While the details panel is in the grid, it can be resized. Drag the edge between it and the
conversation, or Tab to the **Resize inspector** handle on that edge and press **Right** to widen
it or **Left** to narrow it (16px a step; the keys mirror in a right-to-left layout), or **Home** and **End** for the ends. The handle gives screen readers
its width in pixels. It ranges from 280px to
600px, and the conversation column always keeps at least 440px, so a narrower window or a pinned
familiar list can hold the inspector under your choice for a while; the width you chose comes back
when there is room. The default is 360px, and Settings → General shows the current width with a
**Reset**. Of the panel, only that number is remembered on this device. In the drawer layouts there is no
handle; drawers keep their own width.

## Keyboard shortcuts

| Shortcut | What it does |
| --- | --- |
| **Cmd/Ctrl+\\** | Pin or unpin the familiar list (on the compact tier, open or close its drawer) |
| **Cmd/Ctrl+Shift+\\** | Show or hide the inspector |
| **Cmd/Ctrl+K** | Go to the familiar search, revealing the list if it's folded |
| **Cmd/Ctrl+[** and **Cmd/Ctrl+]** | Step to the previous or next familiar, in the list's own order and filter |
| **Cmd/Ctrl+F** | Open a find bar over the conversation that counts the messages and tool calls containing your text |
| **Escape** | Stop the run in progress, as the composer's **esc · stop** control says |

In the find bar, **Enter** and **Shift+Enter** step through the matches, scrolling each into view,
and **Escape** closes it.

These shortcuts work while you're composing and leave your text unchanged. They stay quiet while a
dialog or menu is open, and the rail buttons show shortcut hints. Modal dialogs and input-method
composition don't trigger them.

**Escape** stops a run from the composer, and from anywhere else in the window unless something
else is using the key: an open dialog or menu, another text field such as the familiar search, or
an open drawer, the find bar or a passage waiting to be quoted, which Escape closes first. Holding
the key down doesn't carry on from one to the next. It stops only the run in the chat you're
viewing: a run in another familiar's chat keeps going until you use its **Stop run** control. Your
draft stays where it was, and focus comes back to the composer when the run has stopped.

Typing a letter while nothing editable has focus starts a message: the keystroke moves to the
composer and lands there, unless the composer can't send or a dialog or menu is open.

## Referring to familiars and projects

Use **Add context** in the composer to make clear which familiar or project you mean. Search by
name, identity, or full path: `@` filters familiars and `#` filters workspaces. Suggestions come
from known familiars and from the selected familiar's declared read and write project access. They
show full identities and paths, so you can tell similar names apart. Picking a suggestion inserts
visible reference text at your cursor. It doesn't switch the recipient, delegate work, or grant
file access. To pass work to another familiar, use **Hand off…** (see **Handing off to another
familiar**).

**Settings › Access** lists that same declared access on macOS, Windows and Linux, write grants first, and says plainly that Chat neither enforces nor extends it. The **Access** row in the inspector's Overview opens it. When no access is declared, it says so. When Chat couldn't read the registry or grants, it says that instead, so an unreadable store never looks like an empty one. Check the stores in Coven, then use **Refresh project access** to reread them. Metadata paths containing symbolic links or Windows reparse points are refused rather than followed.

You can also type **`@name`** or **`#project`** directly in your message for inline suggestions.
Use the arrow keys to choose and **Tab** to confirm, or **Escape** to dismiss. The optional
`@{name` / `#{project` opening-brace syntax works too. Completed references use `@{Name}` or
`#{project}` with the full identity or path alongside them, so similarly named choices stay
unambiguous. Email addresses and URL fragments stay ordinary text.

Projects come from the local project registry and the stored direct and group grants that Cave
uses. Chat doesn't infer them from familiar directories or chat history. Read-only and write access
are labeled separately, and only the selected familiar's granted projects appear. Chat reads this
local metadata without needing Cave to run, and it doesn't import conversations or modify
permissions. Without a configured registry and grants, Chat assumes no project access. Choose
**Refresh local data** at the bottom of the details panel's **Overview** after you change grants.

The composer is one framed box: the message field, then a toolbar with attach (**+**, in Coven
Code chats) and **Add context** on the left and **Send** on the right, then a details row. The details row shows what
Chat knows about where the message goes: the familiar and its access (**Full access**, or **Can't run commands** on Antigravity), the
harness the chat runs on, or that a new chat will start on, the model from
**Settings › Model** (**Engine default** when none is set), and the reported chat project, or the
familiar workspace when no chat project has been reported. This is observed context, not a
workspace switch or a permission grant. The arrow beside the model opens **Settings
› Model**. In a narrow window the row wraps and the path is cut short; hover it for the whole path.
On modern desktop webviews the reference picker opens above the app, so long paths don't push the
composer out of view.

## Handing off to another familiar

**Hand off…**, beside **Add context** in the composer, passes work from this familiar's chat to
another familiar.

1. Choose who takes it on, then write the **Brief**. It starts as your current draft, quoted
   passages included. Chat never writes it for you, and your draft stays where it was.
2. **Review handoff** shows exactly what the other familiar will get: one line Chat adds,
   `Handoff from <Name> (<id>):`, then your brief. **Send handoff** sends it, and **Back** goes
   back to edit it.
3. Chat opens the other familiar's chat and runs the brief there, like any message. The run
   indicator, **Stop**, and the familiar list's **New reply** marker work as they always do. The
   message carries **Handoff from <Name>**, with a control that opens the sender's chat.

If a handoff doesn't start, Chat says why and keeps the brief you wrote: **Hand off…** in the same
chat opens with it again. Like a draft, it's kept in memory only.

The inspector’s **Handoffs** tab shows the 20 most recent handoffs you sent or received. A missing reply keeps its recorded outcome. Only a deleted chat is labelled deleted. If a reply is partial, you can read it here. For finished replies you received back, **Add result to message** quotes the reply into your draft and never sends it. If the list can’t fit the entire turn, open the receiving chat to read it.

If Chat can’t read the list, choose **Try again**. If the list is damaged or from a newer version, **Reset handoff list…** offers **Back up and reset**. This keeps a backup and starts a fresh list for all familiars. Chats and drafts stay in place.

Opening the other familiar's chat from a handoff also works when that chat is archived.

Chat runs one turn at a time, so a handoff waits for the current run to finish or be stopped. A
handoff carries text only, and the chat it comes from and the chat it goes to must both be
current: restore an archived chat first. Chat keeps a private record of which chats a handoff
linked, so the Handoffs tab survives a restart. The brief and the reply stay in the chats
themselves (see `SECURITY.md`).

## While a run is going

Run status and **Stop** stay beside the composer. While a run is going, **Send** becomes an **esc ·
stop** control, and Escape stops the run (see **Keyboard shortcuts**). You can keep typing: Chat
doesn't queue messages, so what you type stays in the composer, and you send it once the reply ends.
A line above the composer says so while there's a draft, because the draft covers the placeholder.

Until reply text starts to stream, the end of the thread shows the familiar's avatar with what the
run is doing right now: waiting for the familiar, running a named tool, or stopping. The status counts how long the run has been going. After thirty
seconds without a sign of life, the row says it's still waiting, or still running the tool.

Chat follows a reply as it arrives until you scroll up, however little. Scroll back to the end to
follow again. **Jump to latest** does that for you, and counts the messages that arrived while you
were reading.

Chat stops a message after 30 minutes, so a stuck run can't block your other familiars. The failure report gives the time limit first, followed by any engine diagnostics, so you can ask for a smaller step and send again.

When a run ends, assistive technology announces how: the familiar's outcome and duration, or that
a familiar replied or failed in another chat.

A run belongs to the familiar it was sent to. If you switch to another familiar while it's live:

- that familiar's row in the familiar list reads **Responding…**;
- the status beside the composer names them and says the composer is free once their run finishes
  or is stopped;
- the thread you're viewing doesn't claim the run;
- when you go back to them, their conversation is still there, with the reply still arriving.

When the reply ends, the familiar's row reads **Checking…** while Chat checks the saved conversation. Send waits for that check. You can keep typing in an enabled draft. The same goes after **Stop**: keep typing while the reply stops. If a different saved chat has to load, the editor turns off until it is read, then takes focus back unless you have moved on.

When that run ends, their row reads **New reply** (or **Run failed**) until you open them again. A
run you stop yourself leaves no marker. While the familiar list is folded, you still see them.
On the wide and medium tiers, each such familiar's avatar carries a dot, and the **Familiars**
pin's accessible name gives the count. On the compact tier, the
**Familiars** tab carries the count. During a familiar's first message, before Coven lists its
chat, its row reads **Starting your conversation** and the details panel's Chat row reads
**Starting**.

## Errors and connection details

When Coven is ready, Chat shows no connection details in the transcript. When it isn't, a **Coven
setup required** section shows the status and is open by default.

Error notices have **Copy** and dismiss controls. A notice also clears on your next send, when you
switch familiars, or when you refresh. When a chat's history couldn't be read, its notice offers
**Reload chat**, which reads that chat again without refreshing everything.

## Drafts

Unsent drafts are kept per familiar, in memory only. They survive switching familiars but not
closing the window. Conversation content never reaches browser storage (see `SECURITY.md`), and
only the selected familiar and your **Settings** choices are remembered across restarts.

Select a passage inside one message, yours or a reply, and **Quote selection** appears above the
composer, after the conversation in the tab order. Choosing it adds the passage to the end of the
shown familiar's draft as Markdown quote lines (`> `), with a blank line before and after, and puts
the cursor after it. The draft's existing text and attached files stay as they were, and nothing is
sent. A quote is ordinary draft text: edit or delete it before sending like anything else you type.

- A selection that reaches past one message, or into a name, a **Copy** control, a code block's
  language bar, tool activity, a notice or an attachment card, offers no quote.
- A quote, with its `> ` marks and blank lines, can be up to 4,096 bytes, and the message must stay
  within the 32,768-byte limit. Past either, nothing is added and the action says why. A passage is
  never shortened to fit.
- If the passage changed or left the chat, or the familiar or chat changed, before you choose the
  action, nothing is added and the action asks you to select the passage again.
- **Dismiss quote** or Escape closes the action. While a passage waits to be quoted, the
  conversation holds its place instead of following a streaming reply.
- Tab reaches the action from the passage, past any links in or after it, even where moving focus
  clears the selection, as it does on macOS and Linux. Clicking elsewhere, Escape in the
  conversation, a new selection, or Tab out of the conversation and composer lets the passage go.
- The selection is held in memory only while the action is open, and is never stored.

## When the list is empty

With a connected CLI but no familiars configured, the empty thread and the composer say so instead
of asking you to select from an empty list. The empty thread and the empty familiar list each
offer **Check for familiars**, which refreshes Coven.

While Chat is still connecting, the empty familiar list says it is looking for your familiars.
Without a connected CLI, it says to connect rather than to configure a
familiar, and the empty thread and list offer **Check again** instead. When the Coven CLI or its
engine isn't installed, the empty thread also shows the one command that installs it
(`npm install -g @opencoven/cli` or `coven engine install`) with a **Copy** control. Chat never
runs it for you: run it in a terminal, then choose **Check again**.

The inspector's Overview follows the same states while no familiar is selected. Without a connected
CLI it says to connect, and with none configured it says to configure one; both point at **Refresh
local data** just below. It asks you to select a familiar only when there is one to select.

## Settings

Open **Settings** with the settings (sliders) button above the familiar list or in the thread
header, or press **Cmd/Ctrl+,**. It has seven sections:

- **General:** text size and **Group tool calls**.
- **Model:** what new chats run on, and the model, reasoning and speed each message asks for.
- **Chats:** **Show archived chats**.
- **Access:** the projects Coven declares for the selected familiar.
- **Devices:** the **iPhone companion**.
- **Shortcuts:** every keyboard shortcut.
- **About:** the app version, **Updates**, whether Chat reached the Coven CLI, and what the window stores.

Settings content scrolls inside its panel. Tab past **Close settings** to focus the content, then use the arrow or page keys to scroll; on macOS, use Option+Tab if Tab skips controls. Opening another section starts at its top.

**Settings › Model** chooses what runs your messages:

- **Runs on** (Coven Code, Codex, Claude Code, or Antigravity) applies when a familiar's chat starts. A chat
  keeps what it started on, and the inspector's **Runs on** row shows it. Only Coven Code takes
  attached files, so the composer doesn't offer attaching in a Codex, Claude Code, or Antigravity chat. Antigravity chats require the `agy` adapter in Coven (`coven adapter install agy`) and signing in with `agy login`. Coven 0.5.5, the version Chat installs, continues an Antigravity conversation from one message to the next. With Coven 0.5.3, every message starts a new one, so the familiar doesn't remember earlier ones. With either, it can edit files in its workspace but can't run commands. **Settings › Model** says so when Antigravity is chosen.
- **Model** saves a separate choice for each engine and passes the current chat's choice to the Coven CLI as `--model`. Switching engines or opening a chat on another engine restores that engine's choice, or **Engine default** when none is saved. Choose **Custom model** to enter an ID for that engine. Chat accepts an ID of up to 200 characters that starts with a letter or digit and uses only letters, digits and `_ . / : + -`, and won't send while the field holds anything else.
- **Think longer** and **Speed** are passed as `--think` and `--speed`. Coven Code, Claude Code, and Antigravity
  use them (Antigravity maps them to reasoning effort for models without a fixed effort). Codex ignores them, so Chat doesn't send them to a Codex chat.
- Model choices apply to messages sent from this window on the same engine, in new and existing chats. Thinking and speed remain window preferences. Messages sent from the iPhone companion use the engine's defaults.
- When a run reports its model, the inspector's **Activity** tab shows it under **Model**.
- **Model rounds** sets a positive whole-number allowance from 1 to 4294967295 for each Coven Code message or continuation, with a default of 50. Other engines keep their own behavior. The inspector shows the applied value, consumed rounds and source reported by the runtime; a saved preference alone does not prove application. This allowance is separate from token, cost and time limits. A chat started before Coven 0.5.1 has no allowance (see below). Paired iPhone sends use Chat's default of 50 for Coven Code.

The presets include GPT-6 Astra, GPT-6.1 Sol, GPT-6.1 Terra and GPT-6 Luna, Claude Fable 5.2 and Opus, Sonnet and Haiku 5.5, plus Google Antigravity's Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Helium, Gemini 4 Hydrogen, and Orchestrator models. Coven Code's GPT choices use Codex sign-in and its Google choices route through Antigravity CLI (`antigravity/…`); standalone Codex and Antigravity receive bare model IDs. Older saved IDs remain editable under **Custom model** for their engine and are sent unchanged. A legacy Claude choice paired with Codex is retained for Coven Code, leaving Codex on its own default. A legacy bare GPT or OpenAI reasoning-model choice paired with Claude Code or Antigravity is retained for Codex. Legacy provider-qualified OpenAI/Codex/Antigravity IDs remain with Coven Code, and bare legacy Gemini IDs stay with Antigravity (or Coven Code when already selected); other legacy custom IDs stay with the previously selected engine. Custom IDs are not checked against a preset allowlist, so their availability still depends on that engine and your provider account (Gemini 4 Neon, Gemini 4 Carbon, and Orchestrator require an eligible paid or Workspace/Enterprise Antigravity plan).

### Updates

Chat checks for a newer release a few seconds after it opens, and again whenever you choose **Check for updates** under **About**. When one is available, a dot appears on the settings (sliders) button, at the top of the chat or above the familiar list when that is open, and **About** shows the new version and its notes. Choose **Restart to update** in Settings to install it. On macOS, you can also choose **Coven Chat › Install Update and Restart** directly below **About Coven Chat** when an update is available. Chat then downloads the update, checks its signature against the key built into the app, installs it, and restarts. If a reply is running, finish or stop it before choosing either command. If a check or an install fails, **About** says so in plain words, and **Copy update details** copies the full error.

Chat looks for updates in one place: the `updater` release on [GitHub](https://github.com/OpenCoven/chat/releases). Versions before the first release with the updater can't update themselves, so install that release by hand.

## First-run setup

During setup, Chat asks the selected CLI where the local database lives. It checks the audit schema and references without running a migration. If Chat reports a database problem, keep the database and its companion files together. Let active sessions finish and choose **Check again**. For an unrecognized schema, check for Chat and CLI updates. If the warning persists, share the support code and **Copy Coven version details** with support. Do not delete the database or reinstall over the same data to resolve the warning.

If Coven is still creating or changing the database while Chat checks it, which can happen while Coven starts, Chat looks again up to twice within one second. It only reads: nothing is installed, created or sent again. If it still can't check the database, setup shows `WARD_BUSY`. If it found a recovery journal it shows `WARD_JOURNAL` instead, and for an empty database `WARD_UNVERIFIED`. Wait a few seconds, then choose **Check again**. If it keeps happening, let other Coven work finish first.

On a Mac, Chat first tries to clone the active database and its write-ahead log to temporary storage on the same volume. If their combined size exceeds 1 GiB, both clones must succeed for the check to continue. If you see `WARD_SNAPSHOT_LIMIT`, let active work finish, close other Coven apps and choose **Check again**. Keep all database files together.

Before the chat opens, Chat checks what it needs:

- **Coven:** Chat checks the CLI version before using it. This build accepts Coven 0.5.3 and 0.5.5 with run-budget support. Setup installs 0.5.5. A 0.5.3 copy that Chat installed earlier keeps working, even while a 0.5.5 daemon is running. It skips incompatible copies even if they appear first in your terminal. Each copy gets up to three seconds to answer. If none answers with the right version and one didn't answer in time, because the computer is busy, say, Chat asks you to try again. Setup keeps **Repair Coven** under **If this keeps happening**.
- **Engine:** Chat checks for a stable Coven Code version of 0.9.4 or newer during setup and before each Coven Code message. If the CLI reports a prerelease, a development build or an unreadable version, use the engine update offered by setup. If you set `COVEN_ENGINE_BIN`, update that executable or remove the override first.
- **Sign-in:** a model provider is signed in, through the engine's own sign-in, a Claude
  subscription in Claude Code, ChatGPT, or Google Antigravity (`agy login`).
- **Familiar:** at least one familiar exists.

When everything is in place, you see no setup screen and the chat opens as usual. Otherwise
**Set up Coven Chat** lists each step, and Chat can complete the first two itself.

**Install Coven:**

1. Chat downloads Coven's pinned release for this computer from `github.com/OpenCoven/coven`.
2. Before unpacking, it checks the download against a SHA-256 built into Chat.
3. Chat verifies the staged CLI version and run-budget support in a temporary workspace. It installs the executables under `~/.local/share/opencoven-chat/runtime/<version>` on macOS and Linux or `%LOCALAPPDATA%\Programs\OpenCoven\Chat\runtime\<version>` on Windows.
4. Chat checks the activated version before continuing to engine setup.

On Windows, another program can have the new files open just after they're unpacked. Chat then moves the files themselves instead of their folder, and keeps trying for up to three seconds. If that fails, the earlier copy stays in use and setup says what Windows reported. The next time you install or update Coven, Chat also removes download folders of its own that earlier attempts left behind, once they're a day old.

If setup offers **Update Coven**, Chat can install or repair its managed copy without replacing your terminal installation. Chat checks the managed folder first. If you see “unsupported ward_audit schema fingerprint” or another audit database compatibility error, keep your data in place and check for updates to both Chat and any other apps that use Coven. Coven 0.5.2 cannot open the audit schema created by 0.5.3. If the error persists, include the support code and both version numbers in your report. Keep local paths and conversation contents private.

**Install the engine:** Chat runs `coven engine install`, which downloads and verifies the engine
itself, and shows its output as it goes. When the installed Coven would choose an engine older than
0.9.4, Chat asks it for 0.9.4 by version, with a SHA-256 built into Chat that Coven checks the
download against.

**Update the engine:** Coven keeps the engine it already has when Coven itself is updated, so a
computer that had Coven before Chat can still be on an older engine. On an engine older than 0.9.4,
a ChatGPT familiar's run stops on the first refused connection, and the error doesn't say why. An
engine older than 0.9.3 also can't take the model-round budget Chat sends with every Coven Code
message, so Coven refuses the message. On an engine older than 0.9.1, a familiar that is signed in with Claude also doesn't get
the full access Chat asks for: it is refused shell loops, folders outside its workspace and most
commands, and those engines lack 0.9.1's security fixes. So no chat runs on an older engine: Chat opens on setup, which names the engine
version it found and offers **Update the engine**. That runs the same install. Chat never replaces
an engine that is already new enough. When the install finishes, Chat asks Coven again which engine
it starts. If that is still an older one, the step fails and says which engine Coven starts.

If the `COVEN_ENGINE_BIN` variable points Coven at an older engine, Chat installs nothing, because
Coven would keep using the one the variable names. Setup says so: update that engine or remove the
variable, then reopen Chat.

**Controls:**

- Each install shows its progress; choose **Cancel** to stop it.
- A failed step says why and offers **Try again**.
- **Install it in a terminal instead** shows the command for each step, if you'd rather run it
  yourself.

**Sign in:** sign-in uses accounts you already have.

- **Sign in with Claude:** with Claude Code installed, this runs Claude Code's own browser sign-in
  for your Claude subscription. Without Claude Code, setup shows Anthropic's installer command
  instead.
- **Sign in with ChatGPT:** once the engine is installed, this runs its ChatGPT sign-in using the same account store as your conversations. Setup also checks that store when you reopen Chat.
- **Sign in with Antigravity:** if you use Google Antigravity (`agy`), run `agy login` in a terminal and choose **Check again**. Setup probes `agy login --status` alongside Claude Code and ChatGPT.
- **Fallback link:** both tools open your browser themselves. If one prints a link instead, setup
  shows it with a **Copy** control.
- **Finder launches:** Chat tells the engine where Claude Code and Antigravity (`agy`) are, so runs started from a Chat
  opened in Finder still reach them.

**A familiar:** once Coven is installed, name your first familiar and choose **Create familiar**.
Coven adds it to its list of familiars and creates its workspace, and the chat opens when every
step is done. If the name is already taken, or has no letters or numbers, setup explains why in
plain words and changes nothing. **Check again** re-runs every check, and the chat opens as soon as
they pass.

Coven and an engine new enough are required. When only sign-in or a familiar is missing,
**Continue to Chat** opens the chat anyway. That way a sign-in the check can't see, such as an API
key in the environment, never blocks a working setup.

The checks start Coven, the engine, and Claude Code only to ask their status. Choosing **Install Coven** or **Update Coven** also starts engine setup if needed. If Coven is already compatible, choose **Install the engine** or **Update the engine** separately. Sign-in always happens in your browser with the provider. Chat never sees your password or keys.

<picture><source media="(max-width: 600px)" srcset="assets/brand/runtime-mobile.svg" /><img src="assets/brand/runtime.svg" width="100%" alt="" /></picture>

## Local runtime

The desktop host owns access to Coven. The browser doesn't execute commands, receive credentials,
or connect directly to a daemon. `pnpm dev` and `pnpm preview` render the same interface but can't
reach your installed CLI. Use the desktop app for runtime operations.

The interface shows actual runtime results, not sample familiars, fabricated activity, or timed
assistant replies. When a capability is unavailable, Chat says so instead of simulating it.
Installing Coven doesn't configure a model provider, so complete any provider setup your CLI needs
before you start a run.

New chats run on Coven's bundled `coven-code` engine unless **Settings › Model** says Codex, Claude Code, or Antigravity. Familiar chats run with full access under the desktop user's account, including sends from a paired iPhone. Familiars can change files and run commands without per-turn approval, except on Antigravity, where they can change files but can't run commands. The native runtime supports macOS, Linux, and Windows. Every run's process tree is contained (as a process group on macOS and Linux, and as a kill-on-close job on Windows), so **Stop** ends the Coven CLI together with everything it started.

The frozen SDK artifacts stay pinned. Chat doesn't expand their existing health and conformance
contracts into undocumented chat methods, and the standalone runtime doesn't fall back to Cave.

## Persistent familiar chats

In the familiar list, each familiar has one persistent conversation. Select a familiar to return to
that thread. There's no separate familiar selector or new-conversation chooser.

Rows are ordered by the most recent activity Coven reports, and each row's caption says how long
ago that was. Hover over a caption for the full timestamp; the captions age on their own while the
window stays open. Familiars whose chats carry no readable timestamp come after the rest, in the
CLI's order. Hovering a row shows the familiar's purpose.

The search box matches a familiar's name, identity, or purpose. From the search box, **Enter** opens the first match, **Escape** clears the filter, and the arrow keys move into and along the list; **Home** and **End** go to either end of it. While a filter is on, the folded column lights its search icon, because it shows only the matches. A search that matches nothing offers **Clear search**. Choosing a familiar, by click or by **Enter**, ends the search and puts the cursor in the composer as soon as their thread is ready. A row whose familiar has unsent text leads its preview with **Draft:** and that text. Each row's accessible name says what the row shows beside the familiar's name: responding, stopping, checking saved chat, asks for permission, new reply, work unfinished, run failed, or unsent draft, for example "Astra (responding, unsent draft)". Its description is the draft, or else the last message.

The thread header captions the familiar's name with when their chat last moved (hover for the full
timestamp). An empty thread shows the familiar's purpose under its heading.

Open **Recall** in the details panel to search this familiar’s saved chats. Search by whole words or use a trailing asterisk for a prefix such as `arch*`. Switch between Timeline, Topics, Projects and Memory. **Filters** holds the date range, *Decisions only* and the memory type. Each filter that's on shows as a chip under the search: remove one with its ×, or choose **Clear all** to reset the search and every filter in the current view. Escape closes the filters. Press Enter in the search field to focus the first result when the search is ready. Up from the first result returns to search. **Today** selects your local day and **Clear dates** leaves your other filters and search words in place. On macOS, choose **Today** before using accessibility steppers to adjust dates. Check the chip to confirm the range. In the results, Up and Down move between results, Home and End jump to the first and last, and Enter opens one. After each search a screen reader hears one summary, such as “3 results for release” or “No results for release”. While a new search runs, the last results stay in place, dimmed, until the new ones arrive. **Load more** adds the next results below and moves focus to the first one it added. Dates and the date filters follow your own time zone, so From and Through cover those whole days where you are. The words you searched for are highlighted in each result. In Topics or Projects, choose a group to filter by it. **Edit** under the group renames it, merges it into another one you pick, or hides it, and **Local history** lists those changes so you can undo them. Recall searches the first 12 words of a query up to 512 UTF-8 bytes. Selecting a result opens its original turn. **Results** goes back to the result you're reading, and **Latest** returns to the current conversation. You can keep reading an earlier exchange as a reply arrives.

Expand **Memory and context** to review a quote before adding it to your draft. Edit or remove the text before sending. **Remove quote from draft** matches the whole quoted block, including its date. If you edit the block, remove your version directly in the composer. Pin a note, correct it or retract it without changing the original exchange. A pinned memory shows under its result with its type and when it changed; a note or subject near its limit shows how much room is left. A suggested memory needs your review. Repository mentions grant no access. See [Recall and recovery](docs/recall.md).

The inspector's Overview shows:

- the familiar's purpose, identity, and workspace, each path with its own **Copy** control;
- whether their chat is active, archived, or not yet started;
- the chat's last activity.

**Refresh local data**, at the bottom of the Overview, reloads the familiars and chats from Coven.
**Settings › About** has the same button. The thread header has no refresh button: it holds just
the settings button and, for an archived chat, **Restore chat**. A message that asks you to
refresh names the details panel's button.

Activity reports the run state, and how the most recent run in this window ended and how long it
took. It also counts the messages you sent, the replies, and the tool calls (with failures and a
breakdown by tool) in the loaded transcript. This CLI integration doesn't report tokens, cost, or
timing.

When Chat holds only the most recent part of a chat's history, a quiet line at the top of the thread says so. Nothing has failed, so it isn't an error notice. **Load earlier turns** reads the chat again with two, three, and then four times the usual budget of sessions and bytes, and keeps the transcript on screen, with your place in it, while it loads. Past that, the line points you to the Coven CLI for the rest. Opening another chat starts again from the usual budget, unless you're going back to a familiar that is still replying.

After a successful send from the composer, Chat keeps the history depth you are reading if it can verify the new saved turn directly. If you scrolled up, Chat keeps your place when the visible text passage is still present and unique. **Jump to latest** returns keyboard focus to the conversation. Its new-message count excludes earlier turns you loaded.

Chat and Cave are separate applications. There's no Cave import action or runtime import command,
and Cave history doesn't appear in Chat. Chat doesn't automatically delete previously saved import
files or submit them to a model. Only app-owned history can become a familiar's one Chat thread.

Claude Code and Codex threads continue from the harness's own session store. Antigravity threads continue with Coven 0.5.5. With 0.5.3, each message starts a new one. Coven Code messages require a Coven adapter and engine that declare run-budget v1 support. They resume the actual saved engine transcript, including tool results. If native engine history is missing, stale or mismatched, Chat preserves the saved conversation and reports the failure. A failed or unconfirmed save disables saved continuation. When an older Chat version explicitly carried earlier messages forward by replaying its transcript and has no corresponding engine save, Chat can migrate that conversation once. The first new message carries recent visible messages into a new saved engine session. A notice in the chat records how much was carried forward. Earlier files stay accessible in the conversation, and subsequent messages resume the new engine session. Other older chats use their existing native history. Coven resumes its engine history only without an allowance, so when Coven says so before starting anything, Chat sends that message again without one, once. Those messages run with no model-round limit, and the inspector's **Model rounds** reads **None: this chat started before Coven 0.5.1**.

When a Coven Code message exhausts its model-round allowance, Chat keeps partial output and marks the work unfinished. **Continue saved work** appears only after the native runtime settles and confirms saved backing history; it starts another finite allowance on the same engine conversation. Stop, provider and authentication failures remain separate outcomes.

**Archive chat** and **Delete chat** sit at the bottom of the details panel's **Overview**, and
only once the familiar has a chat. Focus returns to **Delete chat** after its dialog closes.
**Archive chat** keeps the saved history and removes
the familiar from the familiar list. An archived chat shows **Restore chat** in the header itself,
since restoring is what lets you send again. The familiar list shows active chats; turn on **Show
archived chats** in **Settings › Chats** to list archived ones instead. Restoring a chat from that
list turns the archived view off and keeps the restored familiar selected, ready for a message.
Archived history is preserved, and archive state survives refreshes and app restarts.

Coven can also archive a session itself, outside Chat. Chat then shows that chat as read-only: you can still read its history and your unsent draft stays, but nothing can be sent to it. If the chat was archived in Chat too, **Restore chat** returns it to the list and it stays read-only.

**Delete chat** asks for confirmation and is strictly app-local. It removes every saved transcript
the chat is made of (Chat saves one per message you send), the attachments sent in the chat, and
that chat's local draft. Once per launch, Chat also removes what chats deleted in v0.0.5 or
earlier left behind, and staged attachment copies that no saved message names.

What deleting does and doesn't do:

- It doesn't delete the original Coven CLI database records or files, or change Cave history.
- A permanent tombstone prevents rediscovery or restoration of the deleted thread. Deleted
  ancestors aren't replayed through a remaining chat's captured history chain.
- It isn't secure erasure of backups or provider history.
- Lifecycle storage is private, atomically replaced, and bounded to 10,000 entries / 2 MiB. Corrupt
  or full storage reports an error rather than forgetting tombstones.
- Lifecycle actions wait until every active run, including cancellation cleanup, has finished.
  Deleting a chat never cancels an agent.

## Attachments and formatted replies

Use the compact **+** attachment button beside the message field, or drag files onto the
conversation. A drop goes through the same checks as the picker, and a file dropped anywhere else
in the window is ignored rather than opened. Selected files appear as cards with their filename,
size (in KiB above a kibibyte), and a remove control. Sent messages keep their file cards in the
transcript.

A message can be up to 32,768 bytes. Past that, the composer warns you before you send, naming the
exact byte count, since Coven would refuse it. The composer accepts up to four UTF-8 text or code
files, each at most 64 KiB. Chat validates the selected bytes and passes them to Coven as actual
file contents, not just filenames. You can send files with or without a message. The `coven-code`
engine doesn't accept image or PDF input through this transport, so Chat rejects binary files.

Unsent attachments stay in the current window. Failed or cancelled sends keep them available to retry or remove. After you send, click the file’s card in history or focus it and press Enter or Space to read Chat’s saved copy. This also works in archived chats. Use **Previous** and **Next** to read files longer than 500 lines, or enter a number in **Go to line** and press Enter to focus that line. **Copy** copies the entire file even when you’re on the last page. If Chat can’t open a saved copy, choose **Retry preview**. If there’s no copy to retry, attach the original again in an active chat. Native staging is private and bounded to 64 MiB of retained files, and your originals are never modified.

Sending clears the submitted text and attachment cards immediately, so you can compose the next message while the familiar responds. A failed or cancelled send restores its attachments. If you edited the new draft during the run, Chat keeps your edits and asks you to choose **Use files** or remove the previous files before sending. It also asks if the familiar’s chat was replaced or deleted since you attached them. Otherwise Chat restores the original text too.

While a failed run's error notice shows and the restored text or attachments are still in the
composer, the notice offers **Try again**, which sends them once more. What Coven reported about
the failure stays as the last line of the chat, with its own **Copy** control, so it's still there
after you dismiss the notice or reopen the app. When Coven gave no reason, the line says so. That
line leaves out the engine's own log lines below ERROR, which are never the reason a run failed.
When Coven couldn't reach the model's server, the notice names the server and says to check your
internet connection, then use **Try again**.

When a run ends with Claude’s five-hour usage limit, Chat groups matching provider notices from that run into one **Run interrupted** card. The card shows the reset time and time zone from the provider. **Review this turn from the beginning** takes you to the submitted message when it is in the loaded history. Open **View diagnostic report** on desktop to inspect or copy the original failure.

With a compatible Coven Code engine and Claude Code provider, the card lists each researcher's last recorded state. A finished researcher keeps its saved result. After the provider's reset, **Resume** continues a specific unfinished researcher when the provider supplied a checkpoint and the Mac verifies that the installed engine supports recovery in this conversation. Recovery protocol 1 supports older conversations that Coven continues without a model-round allowance. Chats using an allowance keep their saved progress and can draft a follow-up. Chat records the request on the Mac so that a second device can check its outcome. For older runs or a researcher whose outcome is unknown, use **Review this turn from the beginning** and **Draft a follow-up** to choose what to do next. **Stop run** remains available while the familiar is working.

Assistant replies render Markdown headings, lists, emphasis, quotes, code, tables, and task lists.
Wide code and tables scroll inside the message. Raw HTML is disabled, and remote Markdown images
aren't fetched automatically. Only web (`http` and `https`) links and in-page `#` links stay links;
any other destination shows as plain text. Each reply has a **Copy** control that copies its
Markdown source, and so do your own messages. Each fenced code block names its language and has its
own **Copy** control for the code alone. **Wrap lines** folds long lines within that block without changing the copied text. Copy controls are icon buttons, named for what they copy.
A control shows a check and reports "Copied" only after the clipboard accepts the text, and shows a
warning and reports "Copy failed" when it doesn't. The outcome appears as the icon and its tooltip,
and screen readers announce it.

A web link in a reply never opens straight from the message. A click, a middle or modifier click,
or Enter on a focused link first shows **Open this link?**. It names the site on its own line, shows
the full address as plain text, and shows the link's own text when that differs. A Markdown title
never stands in for the address, and when text before an `@` could pass for the site, the review
says which site the link reaches. Chat doesn't rate the site or fetch anything from it.

- **Open** hands exactly the address shown to your default browser, once. In the desktop app, the
  native side checks the address again (an http or https address that names a site, up to 8,192
  bytes, with no sign-in name) and passes it to the system's URL handler: `open -u` on macOS,
  `xdg-open` on Linux, and `url.dll,FileProtocolHandler` through `rundll32` on Windows. The review
  then says "Sent the address to your browser." That means the system took it, not that a page
  loaded. If nothing appears, or the system refused, use **Copy address** and paste it into your
  browser. A link whose address carries a sign-in name is offered to copy only. In a browser
  build, Open is a plain link the browser opens itself.
- **Copy address** says "Copied the address." only after the clipboard accepts it. When the
  clipboard refuses, the review says so and you can try again.
- **Cancel**, Escape, or a click outside closes the review and returns you to the link.

Switching familiar or chat closes an open review, and so does its message going away; focus then
returns to the conversation. Chat won't open or copy an address over 8,192 bytes once encoded, or
one that isn't a complete web address, and never shortens one to fit; the reply's **Copy** still
copies it as written. Because links in a reply carry no address of their own, the right-click menu
offers only text actions. On Windows and Linux, Chat takes the web view's page actions (Back,
Reload, Save as, Print and the like) out of that menu, since they would reload or navigate Chat's
own window, so a right-click with no text to act on, such as on a link with nothing selected, opens
no menu there. Chat keeps no address after the review closes.

Each table in a reply has two icon controls above it. **Copy table Markdown** copies that table's
source exactly as the reply wrote it, escapes, alignment markers, links and inline code included,
and reports "Copied" or "Copy failed" like the other Copy controls. **Expand table** opens the
table in a sheet over the window, labeled as the table as it read when you expanded it: the reply
can keep streaming behind it, but the sheet doesn't change until you close it and expand again.
The sheet scrolls both ways; the conversation and composer stay where they were. Links in the
sheet go through the same **Open this link?** review, and Escape closes only the topmost of the
two. **Close**, Escape or a click outside returns you to the Expand control. Switching familiar or
chat, or the message going away, closes the sheet and returns focus to the conversation. One table
is expanded at a time. Rows stay in the order the reply gave them; there is no sorting, filtering,
editing or file export, and Chat keeps nothing about a table once the sheet closes. Chat offers
the two controls for tables up to 2,000 rows, 64 columns and 256 KB of source, and only when it
can match the table to its exact source in the reply (a table inside a quote, for example, can't
be matched). Past that it says so above the table, which still renders and scrolls, and the
reply's **Copy** still copies everything.

Tool calls appear as activity rows between the prose. Each row expands to the call's input and,
once reported, its result, with each block labeled and given its own **Copy** control. The turn's
header counts the calls it holds and how many failed, whether or not the list is folded.

The runtime can also report a call as data rather than as a `⚒ Name(args)` line: a `tool_start`
frame from the bundled engine, a `tool_use` block in an assistant message, or a `tool_result`
frame. In that case the row also shows the input (cut at 16 KiB, with a note saying so) and, once
reported, the result (a collapsed row says how many lines it holds). The run status also names the
tool that's executing while its row is marked as running.

A run of more than ten consecutive calls folds to its newest six, behind a control that says how
many earlier calls it hides and how many of those failed. By default, two or more calls in a row
also fold into one summary line, such as "Ran 4 commands and read 2 files". While a call is still
going, the line says so first: "Running 1 command; read 2 files". Click it to see each call, or turn off **Group tool calls** in **Settings › General**. The bundled engine's Claude CLI
provider reports calls as text only, so those rows carry the one-line summary alone.

## Missions

The inspector's **Missions** tab asks a familiar to look into something in a project. Coven limits model read requests to your chosen paths and offers the model no editing or command tools. Claude Code runs under your Mac account. This mode relies on the approved Claude Code build and provides no OS sandbox for files, processes or network access. Use trusted projects and review the paths before sending.

Missions need all of these:

- **Coven 0.5.5**, the version Chat installs, or 0.5.3. Each offers one mission format, `r0-read.2`. Chat sends only that and never falls back to another.
- **A Mac with Apple silicon.** On other computers the tab says missions aren't available there.
- **Claude Code 2.1.305.** Coven can't start a mission with any other version. When Chat finds another one, or none, it shows the command to run. That changes the version for everything on the computer that uses Claude Code.
- **Your own Anthropic API key**, saved with `pbpaste | coven automations api-key set`. Anthropic bills it, and a Claude subscription doesn't cover missions. What the familiar reads goes to Anthropic.

Coven also won't start a mission on a computer where an organization manages Claude Code's settings, or with a Claude Code 2.1.305 that isn't Anthropic's own build. It doesn't say which check failed, so Chat lists what to try.

Chat v0.1.10 and v0.1.11 ask for the older format, so their tab says read-only missions are unavailable. Update to v0.1.12 or newer. Keep Coven 0.5.3 or newer: downgrading can make the local database unreadable.

We haven't yet seen a mission finish with a report on Coven 0.5.3, because that takes a paid model run. [What was checked](docs/verification/2026-12-16-missions-scoped-read.md)

Before your first mission, the tab lists these steps in short form above the form.

1. Give the mission a title, say what to look into, and choose a project folder and a time
   limit. The folder list offers the familiar's declared projects. The title and the
   instructions show how much room is left near their limits, and the form says what is still
   missing before you can review. Once missions are listed, the form waits behind **New
   mission**; **Cancel** clears it.
2. **Choose files and folders** lists the project. Add the files and folders the familiar may
   read, up to 32. Coven doesn't accept a whole project or a top-level folder with everything in
   it, so open the folder and add what's inside. Chat leaves out links, `.git` and `.env` files.
   For a project that isn't one of the familiar's own, type each path instead. Changing the
   project empties the list. Coven won't read a file over 1 MB or one that is a hard link, and
   Chat says so before sending. If the project's path goes through a link, Chat asks for the real
   path.
3. **Review mission** shows exactly what will be sent: the title and instructions first, then the
   familiar and the version Coven has on record for it, the project, each file and folder it may
   read, where that goes, and the time limit. The exact revision is under **Technical details**. Nothing is sent until you choose
   **Send mission**.
4. The mission then shows Coven's state for it, such as *Waiting to start*, *Running*,
   *Finished* or *Couldn't run*, with the reason in plain words. **Cancel mission** asks Coven to
   stop one that hasn't finished, after you confirm. If Coven doesn't confirm the stop, Chat
   keeps asking and says so. Once a mission ends, its project, files and usage fold under
   **Mission details**. Chat shows how it ended and how many reports Coven counts, not the reports.

*Outcome unknown* means Coven can't confirm how a mission ended. With Coven 0.5.3 that follows a
cancel, a time limit, a failed run or a Coven restart while the mission was running. Coven then
keeps that familiar's place in that project, and has no command yet that frees it. Use another
project, or another familiar, for the next mission.

*Can't check* means Chat can’t confirm the current state. The card names the last state it saw, if any, and says it may be out of date. Chat keeps asking when it can’t reach Coven. If automatic updates stop, choose **Check again** to resume them. Chat can follow four running missions at a time, so you may need to wait for another to finish.

A mission sent in the older `r0-read.1` format still opens, and its card names that format.

Older versions such as Coven 0.4.10 lack the Missions command. In that case the tab says **Missions need a newer version of Coven**.

When Chat can't confirm that Coven received a mission, the mission shows *Checking whether Coven
received this mission* and Chat keeps asking with the same request. It never reports that nothing
happened until Coven confirms it. If the familiar changed after you reviewed a mission, Coven
refuses it, and Chat asks you to review it again.

When the familiar can't take a mission, the tab says why and offers **Try again**. That happens
when Coven is too old to have missions, isn't running, doesn't know the familiar yet, or has
withdrawn its current version, and when no API key is saved or Coven can't read it. Where a
command fixes it, the tab shows that command with **Copy command** beside it. Each case is one notice: a heading that names it, what to do, and **Try
again**. When Chat can't
check the familiar or load its earlier missions at all, the tab shows one error card with **Try
again**. The raw errors stay folded under **Technical details**, with a copy control.

Chat keeps each mission's recovery keys in a private folder. After restart, the card identifies the owner Coven reported: *This computer's Coven* for a local owner, with the exact identifier under **Technical details**. Each card's state is a labelled pill, and usage reads like *450 tokens read from cache, 0 written*. If Chat closed before receiving the first answer, it may have no verified owner. It keeps that record and says why it cannot show the mission. If Coven cannot find a previously acknowledged mission, restore the original Coven setup and choose **Check again**. **Remove** forgets a finished mission after one confirmation in the card (**Keep** leaves it). A card Coven can't describe yet says why with a short label: *Checking*, *Not sent*, *Not found*, *Owner unverified* or *Other Coven setup*. The window never receives recovery keys, and no mission text reaches browser storage. See `SECURITY.md` and `docs/mission-storage-design.md`.

## Remote screen (VNC)

Open **Screen** in a familiar’s inspector. The desktop app lists **My devices** automatically. Search by name or operating system, choose an online Mac, enter your Mac account’s user name and password and choose **Connect**. Use the destination Mac’s local account name and login password. Each field must fit in 63 UTF-8 bytes. If the Mac refuses a saved sign-in, Chat switches to manual entry and retains the saved record until you update or forget it. Local Chat and personal devices work without a subscription or WorkOS account.

- **My devices** uses your local Tailscale connection. Online means Tailscale sees the computer. Compatible means Chat supports its operating system for direct viewing. Chat checks Screen Sharing only when you connect. Turn on System Settings → General → Sharing → Screen Sharing on the Mac and allow your account. Check Tailscale on both computers and use **Refresh devices** if a Mac is missing. The list also refreshes automatically.
- **Cloud machines** is optional. In a [configured build](docs/remote-screens.md), choose **Sign in with WorkOS** and finish in your system browser. Chat shows your subscription status and assigned desktops. Choose a ready machine and **Connect**. For **Sleeping**, ask your operator to start the machine. For **No display**, ask your operator for a graphical desktop. Chat never provisions or wakes a sandbox. Use **Switch account** or **Sign out** to change accounts.
- **Add a connection** accepts a manual `vnc://` Mac Tailscale name or address with an optional port (default 5900), or a VNC WebSocket bridge. Use a trusted `wss://` bridge for other operating systems. Plain `ws://` has no transport encryption. Check the destination before entering credentials.

Every connection and reconnection starts in **View only**. Clear it to send keyboard and pointer input. Choose **Fit**, **Actual size** or **Expand** to adjust the display. Moving between inspector tabs or hiding the inspector preserves the same familiar’s session. Choosing another familiar, **Close screen** or closing the window ends it. Use **Disconnect** to stay on Screen and **Reconnect** to try again. A familiar cannot see or drive your screen. Engine work is tracked in [OpenCoven/coven-code#647](https://github.com/OpenCoven/coven-code/issues/647) and [OpenCoven/coven#1970](https://github.com/OpenCoven/coven/issues/1970).

Only a selected Tailscale Mac offers **Save sign-in on this computer**. After a successful connection, approve the system prompt to store it in the operating system’s password store. Chat asks again before using it on a verified connection. **Forget sign-in** works even if the Mac is offline. If the Mac is no longer listed, open **Saved sign-ins** and choose **Forget**. Editing an address clears the sign-in fields. Chat does not write screen addresses, passwords, grants or tokens to browser storage. See the [security boundaries](SECURITY.md).

The native relay permits two screens at once, limits sends to 64 KiB and incoming WebSocket messages to 16 MiB, and refuses redirects. Direct Mac access requires an active tunnel, matching local and peer addresses, current Tailscale peer identity and Apple Remote Desktop authentication over RFB 3.7 or later 3.x. The tunnel protects VNC traffic. Socket setup and the initial direct protocol negotiation share a 15-second deadline. The viewer bounds the rest of the handshake to 30 seconds, pausing for user input or consent. Screen needs the desktop app.

The VNC client is [noVNC](https://github.com/novnc/noVNC) 1.7.0, vendored
under `src/vendor/novnc` (MPL-2.0); see its `README.md` for provenance.

## Familiar avatars

Chat shows the emblem of each familiar’s Order throughout the window. For the Supreme, Chat uses the lioness by default and the lion for explicitly masculine pronouns. If Coven omits the Order, Chat looks it up by familiar ID in the local `familiars.toml`. If the Order is unknown or the emblem cannot load, Chat falls back to the familiar’s portrait, then its initial.

Your familiar's portrait lives at
`~/.coven/workspaces/familiars/<familiarName>/avatars/<familiarName>.png`.
The verified directory is `avatars`, not `assets`. Chat resolves it from the workspace Coven
reports, rather than assuming your home directory or ignoring a custom Coven home.

The desktop host makes a small PNG thumbnail for the interface without changing your original
file. It recognizes PNG or JPEG content, including JPEG portraits saved with a `.png` filename. A
familiar without a portrait keeps its initial as a fallback, and the webview never receives general
filesystem access.

The **Add context** picker lists familiars as rows with their avatar, name, ID, role and purpose. A click, a tap or **Enter** inserts the reference.

Click the familiar's avatar or name beside an assistant reply to open their portrait in the inspector without leaving the conversation. Hover over the portrait or move focus to its Purpose region to read the familiar's configured role and purpose.

## Existing local data

Earlier development builds kept chats and notes in an IndexedDB database
named `opencoven-chat`. This app doesn't read, convert, or delete that
database, and never sends its contents to a model. The production application
identifier is still `ai.opencoven.chat`; no demo identity replaces it.

<picture><source media="(max-width: 600px)" srcset="assets/brand/developers-mobile.svg" /><img src="assets/brand/developers.svg" width="100%" alt="" /></picture>

## Developer setup

You need Node.js `24.18.1`, `pnpm` `10.34.0` through Corepack, Rust `1.95.0`
with `clippy` and `rustfmt`, and your platform's Tauri dependencies. See
[`docs/developer-toolchains.md`](docs/developer-toolchains.md) for the full
toolchain list.

```bash
corepack enable
pnpm install:clean
pnpm app:dev
```

The desktop app uses the Vite dev server on port `4173` by default. To run the browser tests, install both Playwright browsers after `pnpm install:clean`. The suite starts its own production preview on port `4174`.

```bash
pnpm exec playwright install chromium webkit
pnpm test:e2e
```

| Script | Purpose |
| --- | --- |
| `pnpm dev` | Render the desktop interface in a browser |
| `pnpm build` | Build production web assets |
| `pnpm typecheck` | Run TypeScript with `--noEmit` |
| `pnpm lint` | Run Biome checks |
| `pnpm test:unit` | Run the normal and heavy Vitest suites |
| `pnpm test:e2e` | Run Playwright against the production preview |
| `pnpm cargo:fmt` | Check Rust formatting |
| `pnpm cargo:check` | Compile all Rust targets |
| `pnpm cargo:clippy` | Run Rust lints |
| `pnpm cargo:test` | Run Rust tests |
| `pnpm app:dev` | Start the hot-reloading desktop app |
| `pnpm app:build` | Package the desktop app |

## Native boundaries

Runtime operations cross typed, narrowly scoped Tauri commands. Chat exposes no generic shell,
filesystem, or HTTP command to the webview, and grants no Tauri shell, filesystem, opener, or
network plugin permission. The main window's capability, `src-tauri/capabilities/default.json`,
lets it invoke only:

- the fourteen `coven_runtime_*` commands the chat interface uses, among them
  `coven_runtime_handoffs`, which lists a familiar’s handoffs and can back up and reset an unreadable list after confirmation (#782, #996),
- the nine `mission_*` commands that list a familiar's own project for choosing what a mission may
  read, send one read-only mission, follow it, cancel it and remove it (#155, #967), which keep each mission's keys on the native side,
- the four `setup_*` commands of first-run setup,
- the five `companion_*` commands of the opt-in iPhone companion,
- the eleven `coven_screen_*` commands for the relay, device inventory, saved sign-ins and cloud accounts,
- `open_reviewed_link`, which hands one reviewed web address from the link review to the system's
  default browser (#505),
- `updater_check` and `updater_install`, which check for a signed update and install it on request,
- Tauri's event listen and unlisten, so the window can follow runs started from the iPhone and respond to the macOS update command,
- Tauri's permission to set its own window title.

The Cave adapter and app-identity commands stay registered for native and conformance coverage,
but the webview can't reach them.

The reviewed Cave adapter stays in the repository for its independent native and conformance
coverage. The single Chat entrypoint doesn't start it, pair with it, or require its credentials.
Removing the old UI modes doesn't rewrite the protected release evidence or broaden existing trust
boundaries.

## Protected conformance

The product UI and the historical Phase 1 release gate are separate.
[`docs/phase1-conformance.md`](docs/phase1-conformance.md) documents the
immutable native gate and real-authority three-platform matrix.

`contract-canary.lock.json` pins reviewed SDK and Cave commits, packed
tarball digests, and the Client v1 authority fixture.
`phase1-conformance.lock.json` independently pins the real-authority release
candidate. Neither lock pins the chat interface in `src/coven/`, so changes
there need no repin.

```bash
pnpm test:contract-canary -- --sdk-root <sdk-root> --cave-root <cave-root>
/bin/sh scripts/phase1-conformance-launcher.sh "$(command -v node)"
pnpm test:native-e2e
```

Conformance requires the exact counterpart checkouts and platform authority
described in its guide.

> **Note:** A successful local UI build is not evidence of a successful protected conformance run.

## Delivery and releases

For open work, see [GitHub issues](https://github.com/OpenCoven/chat/issues).
For shipped changes, see [`docs/release-notes/`](docs/release-notes/).
For maintainers, [`docs/roadmap.md`](docs/roadmap.md) lists what's next and what each open item waits on.

CI runs frontend, browser, Rust, packed-artifact, and native lifecycle coverage. The heavy Phase 1
Vitest suites test the conformance scripts rather than the app, so a pull request runs them only
when it changes something outside the chat UI, the browser suite, or prose. Every push to `main`
runs them regardless.

Releases are cut from signed `v*` tags through
[`.github/workflows/release.yml`](.github/workflows/release.yml). The
[release guide](docs/releasing.md) covers platform bundles, signing,
checksums, rehearsals, and recovery.

<picture><source media="(max-width: 600px)" srcset="assets/brand/companion-mobile.svg" /><img src="assets/brand/companion.svg" width="100%" alt="" /></picture>

## iPhone companion

Open **Settings › Devices**, choose **iPhone companion**, then **Turn on companion**. Keep Chat running on an awake Mac. Use the same local network by default, or choose **Tailscale** when both devices are on the same tailnet. If you switch between these modes, pair again with the new code. The iPhone app reads your Chat conversations, sends text, streams replies and stops runs through the same Coven runtime on your Mac. See [pairing, builds, and verification](docs/iphone-companion.md).
