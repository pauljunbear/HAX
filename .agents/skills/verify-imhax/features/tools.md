# Render, trace and carry an edit

Run from the root with Node 22.13+ and both lockfiles installed. See [assistant setup](../../../../mcp/README.md). Use a dedicated new workspace with a copy of a small JPEG or PNG. Capture the checker hashes for `mcp/test.mjs` and `mcp/origami.test.mjs`. The standalone server does not require Next. Check its registered root and tool list before editing.

- Run `npm run test:mcp` and, for effect changes, `npm run test:effects --prefix mcp`. Check the real client’s render count and the skip lines. A skipped full sweep is unknown. Unknown filters, unsafe paths, attempted overwrites and cancellation must leave the source unchanged.
- Ask the assistant for `get_look` with `mix-signal-red`. Save JSON, render a new PNG and run `inspect_pixel` on the same source at the center. Compare layer names and colors with Studio at matching dimensions. Save filenames and checksums. Repeat a save with the same name and verify refusal.
- In Studio bookmark Signal red, choose Night bus and open Loop. Choose the bookmark as the start. Scrub to each end and export a two-second GIF and ZIP. Inspect duration, frame count, PNG dimensions, script, recipes and instructions. Repeat using `export_origami` with the same start and end recipes. Compare files with the source identity recorded.
- For a separate checkout at `0a88a5f19cb017eef2fa201233d37f77322b09ae` run `ORIGAMI_SOURCE=/absolute/path/to/origami-oss node --test mcp/origami.test.mjs`. Expect one invalid-patch rejection and four working durations. The upstream JavaScript verifier runs against a simulated host for input and output ports. Native editor wiring is a separate smoke test.

The test client owns a temporary directory and subprocess. Let it shut down. Retain only the intended artifacts and reports outside Git. For the review page use [Studio cleanup](studio.md). The local client, file protections, pixel inspection, ZIP and upstream JavaScript checks ran on 18 December 2026.
