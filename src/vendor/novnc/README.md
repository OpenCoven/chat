# Vendored noVNC

This directory contains `core/` and `vendor/` from the `@novnc/novnc` npm package, version **1.7.0** (upstream tarball SHA-256 `32689f18d6abe96bc6530828a6bd0b9ae33bda07c083a6575ed255b5a8f2e903`), licensed under the Mozilla Public License 2.0 (see `LICENSE.txt`).

OpenCoven Chat carries one change to `core/rfb.js` for #1017. Each client keeps at most one pending viewport animation frame and cancels it on disconnect. Otherwise an obscured WebView can retain disconnected clients and their framebuffers until paint resumes. The remote resize request still runs independently. The adjacent `core/rfb.d.ts` describes the API used by Chat.

The package is vendored because `pnpm-lock.yaml` is pinned by `phase1-conformance.lock.json`. Changing that dependency requires a governed rebinding. Biome skips this tree (`biome.json`).

To upgrade, replace the upstream files, preserve the local declaration, update the version and digest here and reapply the resize fix if still needed. Run `src/coven/screen-resize.test.ts`, the viewer tests and the remote screen browser journeys.
