# Installed updates to Coven Chat 0.1.5

Five installer paths have observed in-app updates to the published 0.1.5 release. Each observation starts with a manually installed earlier version and checks the conversation in the relaunched application. The source receipts record which OS, package, and architecture were exercised. [Updater acceptance issue](https://github.com/OpenCoven/chat/issues/539)

| Installed package | Update | Observation |
| --- | --- | --- |
| Apple silicon DMG on macOS | 0.1.3 → 0.1.5 | Chat restarted from the same application bundle. Its executable matched the signed updater archive. Eight headings and 40 text passages matched the previous chat after the engine update. [Mac receipt](https://github.com/OpenCoven/chat/issues/539#issuecomment-7369442136) |
| Intel DMG on an x86-64 macOS runner | 0.1.4 → 0.1.5 | The installed executable matched the reference from each published DMG. Restart to update opened a new process and both saved headings reappeared. Check again reported 0.1.5 was current. [Intel receipt](https://github.com/OpenCoven/chat/issues/539#issuecomment-7452888756) |
| Windows x64 MSI on Windows 11 ARM64 | 0.1.4 → 0.1.5 | The app restarted and reopened the same conversation. Five recorded passages matched. [MSI receipt](https://github.com/OpenCoven/chat/issues/539#issuecomment-7376145953) |
| amd64 Debian package on Ubuntu ARM64 with Rosetta | 0.1.4 → 0.1.5 | The first run confirmed the package update. A second run launched from GNOME’s application menu and observed automatic relaunch and both saved passages. [First observation](https://github.com/OpenCoven/chat/issues/539#issuecomment-7395545974) · [Menu launch](https://github.com/OpenCoven/chat/issues/539#issuecomment-7418824190) |
| amd64 AppImage on x86-64 Ubuntu | 0.1.4 → 0.1.5 | The executable at the same path changed to the published 0.1.5 digest. A new process reopened both passages and About reported 0.1.5. [AppImage receipt](https://github.com/OpenCoven/chat/issues/539#issuecomment-7438273309) |

Two observations remain open. The Windows NSIS operator is checking automatic relaunch, installer registration, and retained conversation. The original 0.1.3 operator plan also calls for an About-window observation while 0.1.3 was still the current live release. That row requires a contemporaneous capture. [Operator plan](v0.1.3-operator-plan.md) · [Current issue state](https://github.com/OpenCoven/chat/issues/539)
