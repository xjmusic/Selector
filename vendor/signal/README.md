# Signal's Node client (vendored)

This is **Signal's client for Node and Electron**, copied unchanged from `sdk/node/` of Signal's own repository (outrightmental/operations), which is private. It is here so XJ Selector builds without that repository, and so anyone can read every line of what usage reporting does.

What it is, and nothing more:

- `core/`: Signal's reference core. It adds a session's numbers up in memory and folds them into one summary of a few dozen bytes (Signal's wire protocol v1: a fixed layout of numbers, no text).
- `client.mjs`: the client around the core. The consent states (nothing is written to the disk or sent before a yes), one POST per session end to `https://in.signal.outright.io/v1/s`, at most eight requests a day, a backoff when the server is busy, and a `finish()` that waits at most a second at quit.
- `store.mjs`, `transport.mjs`, `host.mjs`: the two small files it keeps, how a summary leaves, and the kill switches and the device class (from the number of cores and the amount of memory only).
- `signal.mjs`: the one module the app imports.

It has no dependencies: Node alone.

`SHA256SUMS` pins every file. `src/main/signal/vendor.test.ts` checks them, so a change made here instead of in Signal's repository fails the tests.

To update it, copy `sdk/node/` from Signal again, write `SHA256SUMS` again (`sha256sum` over every `.mjs`, sorted by path), and run `pnpm test`.

What XJ Selector sends with it: [PRIVACY.md](../../PRIVACY.md). What it counts: [`.signal/`](../../.signal), from which `src/main/signal/catalog.mjs` is generated (`signal gen --js .signal -o src/main/signal/catalog.mjs`).
