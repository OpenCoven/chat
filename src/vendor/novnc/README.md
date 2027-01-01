# Vendored noVNC

This directory contains `core/` and `vendor/` from the `@novnc/novnc` npm package, version **1.7.0** (upstream tarball SHA-256 `32689f18d6abe96bc6530828a6bd0b9ae33bda07c083a6575ed255b5a8f2e903`), licensed under the Mozilla Public License 2.0 (see `LICENSE.txt`).

OpenCoven Chat carries a change to `core/rfb.js` for #1017. Each client keeps at most one pending viewport animation frame and cancels it on disconnect. Otherwise an obscured WebView can retain disconnected clients and their framebuffers until paint resumes. The remote resize request still runs independently. The adjacent `core/rfb.d.ts` describes the API used by Chat.

For #1019, `core/rfb.js` and `core/util/events.js` also release the last mouse capture target at disconnect. The fallback for queued context menus must not keep a detached framebuffer reachable or deliver input to a departed viewer.

The package is vendored because `pnpm-lock.yaml` is pinned by `phase1-conformance.lock.json`. Changing that dependency requires a governed rebinding. Biome skips this tree (`biome.json`).

To upgrade, replace the upstream files, preserve the local declaration, update the version and digest here and reapply the resize and capture fixes if still needed. Run `src/coven/screen-resize.test.ts`, the viewer tests and the remote screen browser journeys.
