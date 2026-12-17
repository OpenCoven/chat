# Remote screens

## Personal Macs

The desktop app reads the local Tailscale client's structured status when Screen opens, when it becomes visible again and every 30 seconds while visible or monitoring the selected machine. It uses the installed CLI, including CLI mode for the macOS app bundle. It does not need a Tailscale API key or scan for listening ports. A running tunnel and a client reporting the stable tailnet ID are required. The machine list excludes this computer and distinguishes compatibility from online status. Check Screen Sharing and account permissions on the destination Mac if the selected connection fails.

The native relay binds a selection to the current tailnet, local node and remote node. It checks the actual socket endpoints, fresh inventory and local Tailscale identity information before forwarding data. It repeats those checks while connected. The manual Mac address path uses the same checks. Saved credentials are available only for a selected machine with a matching live relay and a separate native confirmation. The password goes to noVNC during authentication. See [SECURITY.md](../SECURITY.md) for details.

## Optional cloud configuration

Use a trusted build environment and an approved staging deployment of the [Coven Agents gateway](https://github.com/OpenCoven/coven-agents/pull/354). The gateway owns authorization and provider access. Chat needs only public build settings. Leave them unset for a local-only build.

| Build variable | Value |
| --- | --- |
| `OPENCOVEN_SCREEN_WORKOS_CLIENT_ID` | Public AuthKit client ID matching the gateway |
| `OPENCOVEN_SCREEN_GATEWAY` | Dedicated HTTPS origin without paths, user information, queries or fragments |
| `OPENCOVEN_SCREEN_WORKOS_ISSUER_MODE` | Default `client`. Use `legacy` only when both the WorkOS environment and the gateway require that issuer |
| `OPENCOVEN_SCREEN_ACCOUNT_ORIGIN` | Hosted billing site origin. Set the staging origin for staging builds. Defaults to `https://agents.opencoven.ai`. Chat opens only its `/account` page |

Register `http://127.0.0.1:*/callback` as a non-default [native loopback redirect](https://workos.com/docs/reference/authkit/authentication/get-authorization-url) and configure the environment's browser logout destination. Check the [session issuer](https://workos.com/docs/reference/authkit/session-tokens) before building. Use public-client PKCE with S256. No WorkOS secret, database URL, billing credential or Daytona key belongs in Chat.

An explicit sign-in opens the system browser. A three-minute loopback listener accepts only the expected path, host and single-use state. Cancellation closes the listener. The native host exchanges the code and restores or refreshes the session from the OS credential store. Sign-out removes the matching local record, ends active cloud leases and opens WorkOS logout in the browser. Finish browser sign-out if the browser cannot launch. Changing the client or gateway uses a separate credential namespace.

The gateway must find exactly one verified account, an eligible subscription and a matching private, unrestricted, persistent desktop association. Check the assigned image and running graphical service before testing. Ready reports provider lifecycle status. The gateway checks graphics on explicit connection to avoid extending provider activity during listing. No resource is created or woken. The stream uses a single-use grant, periodic reauthorization and renewal for the same account and machine. A failure closes the connection. Reconnect requests a fresh grant.

## Qualification and rollback

- Run `pnpm test`, `pnpm cargo:test` and `pnpm exec playwright test e2e/journeys/remote-screen.spec.ts`. For aggregate counts without a peer connection, run `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib local_inventory_counts_only -- --ignored --nocapture`.
- Use the companion gateway's loopback fixture with `CHAT_GATEWAY_FIXTURE` set to the private connection file. Run `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib subscriber_gateway_loopback -- --ignored --nocapture`. This exercises the Rust connection and grant protocol using synthetic identities.
- With permission, verify an actual Mac connection, view-only input suppression, explicit control, reconnect, native save and forget, and loss of access when the peer leaves the tailnet. Use an isolated account and avoid capturing private screens, names or addresses.
- Against isolated staging, verify browser return, restart and refresh, account switching, entitlement expiration, revocation while connected and sign-out. Record provider and physical evidence separately. Do not put tokens, private addresses, signed links or screen contents in logs.
- To disable cloud access, stop the dedicated gateway, which discards outstanding grants, and omit the public settings in the next build. Personal viewing stays independent.
