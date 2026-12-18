# Edit and compare

## Launch

Use Node 22.13+, npm and a working native canvas install. No account is needed. Resolve the repository root. Run `npm ci` for a clean installation, `npm run verify:worker` and `npm run build` with no other Next process using that checkout’s `.next`. Inspect port ownership first. Never replace an unfamiliar server.

- Regular app from the root with `npm start -- --hostname 127.0.0.1 --port 4317`.
- Optional photo gallery instead with `npm run review -- "/absolute/private/atlas"` after [gallery generation](../../../../README.md). Both use the same local port for this recipe.
- Confirm the serving process belongs to that directory and record `.next/BUILD_ID`. `curl -fsS http://127.0.0.1:4317/api` must return status `ok`. Check the Studio title on `/`. In gallery mode check `/examples/matrix.json` format `imhax-atlas-1` and the source hash. Check again after a surprise.

## Drive

Run `npm run test:e2e -- --config baseUrl=http://127.0.0.1:4317` from the root. Check all specs reported executed tests. See `cypress/e2e` for the controls and downloaded file assertions. Inspect the following in a fresh browser profile.

### Simple editor

1. At `/` check one ruler, real previews, and no inspector. Drag the image left and confirm strength drops. Undo once and compare the canvas pixels. A stationary hold must show the source and leave history untouched. Cancel a second drag with Escape.
2. Search the grid for Atkinson. Check the second row starts below all captions. Select the variant, then use **+** to preview an additional effect. Confirm the selected print agrees with the layered preview. Use Layers to switch, hide and reorder. Open the brush and return focus to Layers.
3. Switch via **More options → Full studio → Simple**. Compare the downloaded recipes and preview pixels. Check the original PNG dimensions after export. At 320px and in landscape confirm both toolbars fit and arrows stay on visible prints. Use a touch device or explicit emulation for a horizontal swipe. Record which was used.
4. Check `cypress/e2e/canvas-editor.cy.ts` and `accessibility.cy.ts`. Simple and Full studio use the same recipe and history. The latter is the direct target of the existing full-tool tests.

### Full studio

1. Open `/studio` or the local gallery at `/examples/#mix-signal-red`. Select a step and then the complete edit. Use Edit in the gallery, then More options → Full studio. On regular Studio use Mixes → Signal red. Capture the four layer names, original photo dimensions and a settled preview.
2. Click Inspect. Move the point with a pointer and the arrow keys. Select Cutout and Edit layer. Confirm the same point and colors in the CPU fallback with `hax:worker` set to `0` in this test origin’s storage and a fresh page. Restore storage. Inspect selection must leave pixels alone.
3. Lock a layer, change opacity, choose a mood and Remix. Undo and redo. Save JSON at each point and compare the held layer’s fields. Invalid JSON should leave the previous edit intact. Check a rapid double image replacement. Only the last image should remain.
4. Try Split, Space, bookmark and Swap. Change a layer blend and restrict it to highlights. Export PNG and JSON and re-open both the original and recipe. Check actual downloaded dimensions and pixels. For a fixed photo under 1,440 pixels compare the raw preview with decoded PNG at equal size. For a larger photo under 8 megapixels and 8,192 pixels per side use Full res, wait for the edited canvas to settle and compare the decoded PNG with that canvas. Toggle back. An Undo should change the recipe, leaving the resolution preference alone. JPEG is lossy.
5. At phone width verify controls, close dialogs and return focus. At `/classic` verify a portrait photo, one local reset, comparison, touch, undo and PNG dimensions. Record errors and warnings separately. Save screenshots and logs.

## Exit

Close only your test contexts. Stop only the server you launched with Ctrl-C after capturing evidence. Read back the saved files after shutdown. Leave a requested review instance running when explicitly part of delivery. Do not clear another process's browser storage or downloads.

Executed locally on 18 December 2026 against the production build. The suite and separate browser runs exercised Studio, the gallery and Classic. Physical touch devices and hosted builds need their own checks. Source lives in `src/components/studio`, `src/components/EditorApp.tsx`, `src/app`, `scripts/atlas.ts` and `scripts/review.mjs`.
