# Remote screens

## Personal Macs

The desktop app reads the local Tailscale client's structured status when Screen opens, when it becomes visible again and every 30 seconds while visible or monitoring the selected machine. It uses the installed CLI, including CLI mode for the macOS app bundle. It does not need a Tailscale API key or scan for listening ports. A running tunnel and a client reporting the stable tailnet ID are required. The machine list excludes this computer and distinguishes compatibility from online status. Check Screen Sharing and account permissions on the destination Mac if the selected connection fails.

The native relay binds a selection to the current tailnet, local node and remote node. It checks the actual socket endpoints, fresh inventory and local Tailscale identity information before forwarding data. It repeats those checks while connected. The manual Mac address path uses the same checks. Saved credentials are available only for a selected machine with a matching live relay and a separate native confirmation. The password goes to noVNC during authentication. See [SECURITY.md](../SECURITY.md) for details.

## Optional cloud configuration

Use a trusted build environment and an approved staging deployment of the [Coven Agents gateway](https://github.com/OpenCoven/coven-agents/blob/main/docs/operations/subscriber-desktops.md). The gateway owns authorization and provider access. Chat needs only public build settings. Leave them unset for a local-only build.

| Build variable | Value |
| --- | --- |
| `OPENCOVEN_SCREEN_WORKOS_CLIENT_ID` | Public AuthKit client ID matching the gateway |
| `OPENCOVEN_SCREEN_GATEWAY` | Dedicated HTTPS origin without paths, user information, queries or fragments |
| `OPENCOVEN_SCREEN_WORKOS_ISSUER_MODE` | Default `client`. Use `legacy` only when both the WorkOS environment and the gateway require that issuer |
| `OPENCOVEN_SCREEN_ACCOUNT_ORIGIN` | Hosted billing site origin. Set the staging origin for staging builds. Defaults to `https://agents.opencoven.ai`. Chat opens only its `/account` page |

Register `http://127.0.0.1:*/callback` as a non-default [native loopback redirect](https://workos.com/docs/reference/authkit/authentication/get-authorization-url) and configure the environment's browser logout destination. Check the [session issuer](https://workos.com/docs/reference/authkit/session-tokens) before building. Use public-client PKCE with S256. No WorkOS secret, database URL, billing credential or Daytona key belongs in Chat.

An explicit sign-in opens the system browser. A three-minute loopback listener accepts only the expected path, host and single-use state. Cancellation closes the listener. The native host exchanges the code and restores or refreshes the session from the OS credential store. Sign-out removes the matching local record, ends active cloud leases and opens WorkOS logout in the browser. Finish browser sign-out if the browser cannot launch. Changing the client or gateway uses a separate credential namespace.

The gateway must find exactly one verified account, an eligible subscription and a matching private, persistent desktop reservation. The staging operator must dedicate a newly prewarmed, verified machine before its first workload or owner credential. Prior work can leave credentials or processes behind, even if history is later pruned. A reserved desktop stays associated across logins and can never return to runner execution. Decommission it through the normal lifecycle when access ends. Check the assigned image and running graphical service before testing. Ready reports provider lifecycle status. The gateway checks graphics on explicit connection to avoid extending provider activity during listing. No resource is created or woken. The stream uses a single-use grant, periodic reauthorization and renewal for the same account and machine. A failure closes the connection. Reconnect requests a fresh grant.

## Local graphical rehearsal on macOS

Use a Mac with a logged-in graphical session. Install the [Chat toolchains](developer-toolchains.md), the published Coven CLI and its pinned engine, OpenSSL 3, a local Docker daemon and Playwright Chromium. Use trusted clean checkouts of Chat and [Coven Agents](https://github.com/OpenCoven/coven-agents/issues/356) with frozen dependencies installed in each. Run the following from Chat, passing the Agents checkout path. If needed, select a local Unix-socket Docker context with `DOCKER_CONTEXT` for this command. Leave `DOCKER_HOST` unset.

```sh
node scripts/cloud-qualification/run.mjs ../coven-agents
```

The default run includes 3,600 seconds of continuous viewing plus build, browser, reconnect and teardown time. Append `5` for a short smoke test. Keep the test window visible and the Mac awake. The first build downloads Debian packages and may populate ordinary tool caches. The script creates and removes its own container, image tag, Keychain, familiar, app copy, local certificates, listeners and test profiles. It never replaces the installed app. Allow several gigabytes of free space for the temporary build.

The temporary debug build embeds Chat's Vite output in Tauri and adds a test controller and a WebView probe. It substitutes private loopback endpoints for WorkOS and the gateway, pins the rehearsal CA in both native clients and directs browser handoff into disposable Chromium contexts. The native callback listener, PKCE exchange, session storage, screen commands, noVNC decoder, viewer controls and WebSocket relay run in the application. A separate keychain persists across the test restart. The temporary build disables local peer discovery, redirects update checks and uses a synthetic familiar. None of those changes or the controller's IPC are compiled into normal builds.

The Agents fixture supplies disposable identities, entitlement records and provider metadata. Its real gateway connects via a private per-run bridge to a network-isolated X11 desktop with Openbox, a terminal and an animated test card. The controller checks for the unique session entry in the temporary Keychain before restart and verifies removal after logout without reading its value. The probe reads pixels from the viewer canvas. It checks blocked input, then enables control and verifies a click on the card and a keystroke in the terminal. It also checks fit, actual size, expansion, window resizing, interruption, repeated reconnects, subscription loss, revocation, account switching and logout.

The command prints an ignored evidence directory under `.artifacts/cloud/`. Check `report.json` for completion, phase timings, app and WebKit renderer CPU and resident memory, changing timecodes and gateway counters. The `studio.png` capture contains only the synthetic framebuffer. The temporary probe reads the 10 Hz timecode after noVNC draws to this canvas. It reports changes and longest gap independently of watchdog timer ticks, which WebKit can coalesce. These measurements describe framebuffer updates. The monitor refresh rate is outside the test. An hour run also records resident memory and checks for open connections again 15 seconds after logout. Age buckets count 100 ms ticks from the synthetic clock, with the final bucket covering 11 or more ticks including clock skew. A gap of eight seconds in either observed changes or controller samples fails the run. A short run cannot certify session renewal or sustained performance. A local pass still leaves the system browser handoff, hosted identity, entitlement, provider lifecycle and production transport to staging verification.

## Qualification and rollback

- Run `pnpm test`, `pnpm cargo:test` and `pnpm exec playwright test e2e/journeys/remote-screen.spec.ts`. For aggregate counts without a peer connection, run `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib local_inventory_counts_only -- --ignored --nocapture`.
- Use the companion gateway's loopback fixture with `CHAT_GATEWAY_FIXTURE` set to the private connection file. Run `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib subscriber_gateway_loopback -- --ignored --nocapture`. This exercises the Rust connection and grant protocol using synthetic identities.
- With permission, verify an actual Mac connection, view-only input suppression, explicit control, reconnect, native save and forget, and loss of access when the peer leaves the tailnet. Use an isolated account and avoid capturing private screens, names or addresses.
- Against isolated staging, verify browser return, restart and refresh, account switching, entitlement expiration, revocation while connected and sign-out. Record provider and physical evidence separately. Do not put tokens, private addresses, signed links or screen contents in logs.
- To disable cloud access, stop the dedicated gateway, which discards outstanding grants, and omit the public settings in the next build. Personal viewing stays independent.
