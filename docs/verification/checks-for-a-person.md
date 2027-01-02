# Checks that need a person

Everything still open from the v0.1.13 to v0.1.17 lists, shortest first. Each one needs someone to listen, touch a real device or sign in to a real account. Automated runs don't count for any of it. This page replaces the [v0.1.13](v0.1.13-operator-plan.md) and [v0.1.14](v0.1.14-operator-plan.md) plans.

Use the newest published installers. Rows marked **v0.1.17** need that version or later. All of it takes about two and a half hours, and each part stands alone.

| Part | You need | About | Post results on |
| --- | --- | --- | --- |
| [1. Trackpad](#1-following-a-reply-with-a-trackpad) | A Mac with a trackpad | 5 min | #1131 |
| [2. Antigravity](#2-a-real-antigravity-account) | A Google Antigravity account | 5 min | #1127 |
| [3. AppImage](#3-the-appimage-on-linux) | A Linux x64 desktop with IBus and a Japanese input method | 10 min | #962, #1150 |
| [4. iPhone](#4-iphone-away-from-wi-fi) | An iPhone, and Tailscale on it and the Mac | 10 min | #1089 |
| [5. Two Macs](#5-screen-between-two-macs) | Two Macs on one Tailscale network | 10 min | #818 |
| [6. Links](#6-links) | A Mac, a Windows x64 PC and a Linux x64 desktop | 10 min each | #515 |
| [7. VoiceOver](#7-voiceover) | A Mac and headphones | 45 min | #808, #851, #944, #782, #1376 |
| [8. Installers](#8-installers) | The same three desktops as Links | 15 min each | #520 |

## Before you start

- Use a separate computer account or a virtual machine. Chat keeps its own data outside Coven's folder, so changing `COVEN_HOME` doesn't protect your real chats.
- Compare the installer's SHA-256 with `SHA256SUMS` from the release: `shasum -a 256 <file>` on a Mac or Linux, `Get-FileHash <file>` on Windows.
- Use made-up messages. Parts that wait for a reply use your own model and may cost a little.
- Post the installer's name, the system version, and pass or fail for each row. If a row fails, keep the first result and open an issue for it.

## 1. Following a reply with a trackpad

Ask for a long reply, such as "Write 60 short numbered lines".

- [ ] While it arrives, scroll up gently with two fingers. Chat stops following, and the text you're reading stays where it is.
- [ ] Scroll back to the end. Chat follows again. If a tall line arrives at that moment it may take one more scroll; that's a known limit.
- [ ] Scroll up, choose **Jump to latest**, then send another long request. Chat follows the new reply to its end.
- [ ] While Chat follows, flick hard towards the newest text so the list bounces. Chat still follows.

## 2. A real Antigravity account

Run `coven adapter install agy`, then `agy login`. In **Settings › Model**, set **Runs on** to **Antigravity**, then message a familiar that has no chat yet.

- [ ] Say "My word is lantern". In the next message, ask for your word. The familiar remembers it.
- [ ] Ask it to run `date`. The chat says **Can't run commands**, and the familiar doesn't run it.
- [ ] Set **Runs on** back. This chat stays on Antigravity.

## 3. The AppImage on Linux

- [ ] With a new account, open the AppImage and start Orca. On the setup window, press H. Orca reads "Set up Coven Chat" as heading level 1, then four steps as heading level 2 (#962).
- [ ] In a chat, switch to Japanese and type `nihongo`. You see Japanese as you type (#1150).
- [ ] Press Space to choose, then Enter. The word goes into the message, and nothing is sent.
- [ ] Switch back to English. Typing works as usual.

## 4. iPhone away from Wi-Fi

Use the newest TestFlight build. In the Mac's iPhone companion settings, choose **Tailscale** under **Connect over**, and select **Start the companion when Chat opens**.

- [ ] Turn Wi-Fi off on the phone. Scan the pairing code. The phone connects.
- [ ] Send a message from the phone. The reply arrives there and on the Mac.
- [ ] Quit Chat on the Mac and open it again. The phone reconnects without pairing again.

## 5. Screen between two Macs

On the second Mac, turn on **System Settings › General › Sharing › Screen Sharing** and allow your account. Sign both Macs in to Tailscale.

- [ ] Open a familiar's **Screen** tab. The second Mac is under **My devices**.
- [ ] Choose it, enter that Mac's user name and password, and choose **Connect**. You see its desktop.
- [ ] Typing and clicking do nothing on the other Mac until you clear **View only**.
- [ ] Choose **Disconnect**, then **Reconnect**. It starts in **View only** again.
- [ ] Enter a wrong password. Chat says what to fix and doesn't show the Mac's address.

## 6. Links

Ask a familiar to reply with these four links, each inside `<` and `>`, then click each one.

- [ ] `https://example.com/handoff-check?x=1`: Chat shows the full address. **Open** opens exactly that address in your default browser. On a Mac, try it with the browser closed and again with it open.
- [ ] Press **Open** again on the same link. Nothing more opens.
- [ ] Press Escape. Focus goes back to the link.
- [ ] `https://name@example.com/`: Chat names the sign-in name and offers **Copy address**, with no **Open**.
- [ ] `https://[::1]:8080/x`: the browser's address bar shows it with the brackets, port and path. An error page is fine.
- [ ] `http://example.com/`: it opens in the default browser.
- [ ] With a second browser installed, only the default one opens.

## 7. VoiceOver

Turn VoiceOver on with ⌘F5. VO means Control and Option together.

**Familiar list (#808)**

- [ ] Send a message that takes a while, then move to that familiar's row. VoiceOver says its name, then "responding".
- [ ] Type a message to another familiar without sending it, and move to its row. VoiceOver says "unsent draft".
- [ ] Type `@` in a message and move to a suggestion with VO and the arrow keys. VO-Space adds it to the message.
- [ ] **v0.1.17:** move into the familiar list. VoiceOver says it's a list and how many familiars it has (#1376).

**Tool calls, code and shortcuts (#1376), v0.1.17**

- [ ] Ask for something that reads two files. Move to each closed tool call. VoiceOver says which file it read and whether it finished.
- [ ] Ask for a code sample with one very long line. Tab to the code. VoiceOver names it, and the arrow keys scroll it sideways.
- [ ] In **Settings › Shortcuts**, VoiceOver says the keys in words, such as "Command plus Backslash".

**Side panels in the smallest window (#851)**

- [ ] Send a message, then open the familiar list over the chat. When the reply finishes, VoiceOver says so. Do the same with the details panel.
- [ ] Press Escape. The panel closes, and focus is on the button that opened it.

**Recall and Missions (#944)**

- [ ] Work through [the list on #944](https://github.com/OpenCoven/chat/issues/944#issuecomment-7692621197). Where it differs from the rows below, follow these.
- [ ] In Recall's **Filters**, choose **Today**, then change the dates with VO-Up and VO-Down. The dates in the filter's chip match what VoiceOver says.
- [ ] Clear the dates, then do the same without choosing **Today** first. Write down whether the filter turns on. In our tests it sometimes didn't.

**Handoffs (#782)**

- [ ] **Hand off…** reads the title of its window, then each familiar as one item: its name, ID and role.
- [ ] **Review handoff** reads the brief. After **Send handoff**, VoiceOver says the run started, and focus is in the other familiar's chat.
- [ ] In the **Handoffs** tab, each row says who sent what, and whether it's working, finished or failed.
- [ ] **Add result to message** puts the reply in your draft and sends nothing.
- [ ] Hand a real task to another familiar. Say whether it understood the brief without seeing the earlier chat.

## 8. Installers

Use a fresh account or snapshot for each: the Mac disk image for your chip, the Windows MSI, the Windows setup wizard, the AppImage and the Debian package.

- [ ] It installs and opens to setup or to a chat. Write down the exact words of any security prompt, including the publisher.
- [ ] **Settings › About** shows the version you downloaded and whether Coven is connected.

**Mac only**

- [ ] Setup reaches a chat, or says in plain words what's missing.
- [ ] In **Settings › Model**, choose **Custom model**, paste `my model` into **Custom model ID**, then send a message. Chat stops the send, points to **Settings › Model** and keeps your draft. Clear that model.
- [ ] Change **Runs on** to another engine you have, then message a familiar that has no chat yet. **Overview** shows the new choice for that chat, and an older chat keeps its own.
- [ ] Set **Runs on** back to **Coven Code**. Attach a file in one Coven Code chat. **Delete chat** in **Overview**, then **Delete from Chat**, removes that chat and its saved file. Another chat still opens.
- [ ] Run `codesign -dvvv "/Applications/Coven Chat.app"` and post the `CDHash` line.

**Windows on an ARM processor, if you have one**

- [ ] On a computer without Coven, setup's **Install Coven** finishes and moves on to the next step (#1121).
