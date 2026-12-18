# imHAX action plan

18 December 2026. This plan separates work available in the local build from proposed work that still needs a decision, new evidence or a release. [Technical findings](studio-audit.md) and [the generated catalog](filter-catalog.md) give the baseline.

## Direction

The promise is simple. Start with a photo, find a look worth keeping, understand what made it work, and carry it into another image or a motion study. A usable first pass should take one click. A careful edit should preserve an individual color choice across many experiments. Every export should have a way back to the settings.

Keep the main image large. Show real previews. Put controls beside their result. Use a short list of compatible next layers instead of exposing a node graph to everyone. Keep the local assistant useful without the browser. Separate visual acceptance from automated evidence.

## Decisions already implemented

| Order | Responsible area   | Work completed locally                                                                                                                        | Evidence to retain                                                                           |
| ----- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 01    | Repository         | Recovered the last local change on a clean branch, compared trees and kept the source checkout intact.                                        | Git tree identity, original reference and branch                                             |
| 02    | Audit              | Indexed source, routes, documentation, dependencies, UI access and effect settings. Compared production startup with actual browser behavior. | Inventory, baseline Cypress run and npm results                                              |
| 03    | Platform           | Replaced the old application toolchain. Made peer resolution strict, separated test globals and removed fake setup assertions.                | Clean install, build, type checks and coverage                                               |
| 04    | Catalog            | Reconciled effect registration with the library. Exposed missing filters and retained older IDs. Generated the range and variant reference.   | Catalog equality test, 113 signatures and reference                                          |
| 05    | Filter math        | Repaired opacity, transparent edges, palette choice, geometry, hand-drawn edges, integer sampling, seeds and mode-specific controls.          | Gradient, alpha, edge, palette and angle probes                                              |
| 06    | Renderer           | Restored headless and background work. Bounded retained buffers. Fixed stale rendering, overlapping source changes, restart and cleanup.      | Worker comparisons, forced failures, queue and memory tests                                  |
| 07    | Performance        | Reduced expensive sampling and reused the latest valid layer result after an edit.                                                            | Paired benchmark and pixel equality, including a 13-layer edit                               |
| 08    | Recipe             | Introduced a checked, versioned edit with order, opacity, visibility, locks, blend, tone and master Mix.                                      | JSON round trips, malformed file rejection, assistant parity                                 |
| 09    | Interaction        | Built a photo-first editor with real thumbnails, reset, bookmarks, split, zoom, keyboard, drag and drop, undo and redo. Preserved Classic.    | Wide and compact screenshots, touch emulation and browser exports                            |
| 10    | Art direction      | Kept 16 looks and added 14 mixes. Added ten blend choices and three smooth tone masks plus all tones.                                         | Print, color and low-light comparisons, mask and rounding tests                              |
| 11    | Origami principles | Made held values persistent, ranked compatible effects, exposed the value at each step and built a controllable loop.                         | Locked layer snapshots, pixel trace and duration tests                                       |
| 12    | Handoff            | Added GIF and ZIP downloads. The kit contains two endpoints, matching recipes and an Origami JavaScript patch with manual progress.           | Downloaded files, duration, verifier and deliberate malformed-patch case                     |
| 13    | Assistant          | Built 12 local tools for discovery, inspection, edits, rendering and handoff. Limited them to a dedicated workspace.                          | Client/server test, cancellation, no-overwrite checks and contact sheets                     |
| 14    | Proof              | Applied the catalog to a private source copy. Created a searchable comparison gallery with cumulative steps, JSON and Studio links.           | 250 rendered examples, source hash, dimensions, matched PNGs and actual photo comparisons    |
| 15    | Maintenance        | Retired unreferenced utilities after tracing consumers, consolidated worker generation and wrote repeatable local verification recipes.       | [Verification map](../.agents/skills/verify-imhax/features/README.md), Git history and build |

## First review session

### 16. Decide which looks deserve the first row

**Local study ready.** The [shoot workflow](shoot.md) adds ten photos, five signature treatments and separate votes for whole frames and crops. Studio previews those treatments using the first readable frame in the sheet. The primary library order is unchanged pending human review.

**Owner** Creative direction. **Effort** One short side-by-side session.

Inspect Signal red, Shadow ink, Sun print, Blue hour and one quiet stock. Look at the cyclist, window edges, small type, highlights and deepest black. Hide the names during comparison. Record the best full image and the best detail separately. Save the exact JSON for every keeper. Do not reorder the whole library based on one photograph.

**Decision rule** A strong general preset should hold up on a portrait, the street frame and a low-light scene. A specialist look can stay if its subject is labeled. Drop duplicate gallery recommendations while preserving the underlying recipe IDs.

### 17. Test the legibility of the new model

**Owner** Product design. **Effort** Three short observed edits.

Ask someone to reproduce a grade while changing the texture, return to the previous edit, find what changed one color and export an editable file. Record the first mistaken click and whether they needed a hint. Watch especially for confusion between replacing the recipe and appending a layer. If users lose an edit, distinguish replacement in the strip and keep undo visible. If they misuse a lock, label its remix scope at the point of action.

**Exit** The user retrieves their version without help, can explain what is locked and successfully opens the saved edit on another photo. A screenshot preference alone does not establish this.

### 18. Check the native handoff

**Owner** Motion and integration. **Prerequisite** Signed Origami Studio on a Mac with available disk space.

Open the kit in a new composition. Align the two PNGs. Attach Time and Opacity following README.txt. Sample at zero, a quarter, half and a full duration. At two seconds the expected opacity is 0, 0.5, 1, 0. Turn Play off. Drive Progress with a drag. Save, close, reopen and repeat. Include a still with transparency to expose the documented black matte.

**Exit** The reopened document plays, manual control reaches both images, and resizing preserves alignment. If the app rejects a port or script, keep the images and JSON available and fix the patch against the observed error. Only after this test should the native bridge be called verified.

## Before release

### 19. Expand full-resolution fidelity checks

**Owner** Imaging. **Prerequisite** A rights-cleared reference set and the original high-resolution files.

A camera-size street photograph is already covered. Four mixes matched the PNG in Full res mode at 2,400 × 1,600. Expand the reference set. Use daylight architecture, dark skin against a bright background, neutral grays, saturated fabric, type, transparent hair and a night source with small bright lights. Record source orientation and color profile. For each photo export the exact recipe at its natural dimensions and compare it with the preview scaled to the same viewing size. Inspect a 100% crop. Isolate spatial effects by testing one effect at a time, then test the combined recipe.

**Decision** Give sample radius, grain size and pattern spacing explicit units. For fixed-pixel recipes preserve old behavior. If people expect the same apparent scale, add a versioned reference dimension to new recipes and scale only fields marked spatial. Test JSON import in both Studio and MCP. Never reinterpret past settings silently.

### 20. Budget large-image memory

**Owner** Renderer. **Prerequisite** Real low-memory mobile hardware and a clean desktop run.

Exercise a small image, 8 MP, 12 MP and a large transparent image. At each size measure startup, input-to-preview delay, source change, export peak and memory after closing. Use repeated edits and cancellation. A 12 MP four-channel byte plane alone requires about 48 MB before extra buffers. Record peak allocations by filter and effect order.

**Exit** The process completes or refuses a file before unsafe allocation, the previous edit survives failure and a second image works without a reload. Prioritize temporary buffer reuse, then a per-session budget. Tile local filters only with enough neighboring pixels for their radius. Use a global pass for histograms and a consistent coordinate system for grain. Verify seams using deliberately hard diagonal edges. A general tile switch would break nonlocal warps.

### 21. Prove real-device interaction

**Owner** Interface and accessibility. **Effort** One iPhone, one Android phone and desktop keyboard access.

Load a photo from the camera roll, rotate the device, change a bottom control, search while the keyboard is open, scroll the layer list, drag Split, bookmark, dismiss Inspect and save. Repeat with larger type, reduced motion and a screen reader. On desktop verify high zoom and control names. Use an actual file picker and actual downloads.

**Exit** No controls become unreachable, the photo remains recoverable and the original stays intact. A failing device gets a specific layout or event fix and a reproducible regression. Keep the device and OS recorded with the observation.

### 22. Qualify performance in the editor

**Owner** Performance. **Prerequisite** Stable power, repeatable device state and a frozen fixture set.

Start with the existing paired benchmark. Add the delay from the last slider event to the first correct painted frame. Split cold start, warm preview, queue backlog and full export. Record median and tail latency along with sample count, memory, CPU path and browser versions. Compare the same dimensions and settings. Verify pixels alongside every timing.

**Decision** Accelerate whichever operation dominates a real trace. Consider a GPU implementation first for separable blur and point color transforms. Require a cross-device reference, context loss recovery and a measured gain including transfer cost. Keep the CPU implementation for exact comparison and fallback.

### 23. Protect interoperability and data

**Owner** Tooling. **Prerequisite** A second client alongside the existing client.

Run a saved recipe through browser → local assistant → browser. Inspect a color, hide a layer, save a second version and export both at matched size. Test a corrupted recipe, long filenames, duplicate output names, an unsupported link and a canceled render. Confirm no source is overwritten and a failed batch leaves the previous recipe valid. Record version support and add a migration before changing stored semantics.

**Exit** Both clients discover the same tools and reproduce the edits. No client receives ambient access to the photo library. Keep network services out of the local tool unless a new use case explicitly requires one.

### 24. Resolve release ownership

**Owner** Repository owner and release engineer. **Prerequisite** Confirm the target branch, public release intention and license statement.

Resolve the MIT/ISC inconsistency before redistributing. Keep vendored notices and the original art rights separate. Verify a clean install of each lockfile, compare the generated worker, run the [feature checks](../.agents/skills/verify-imhax/features/README.md) and inspect production assets for personal data. Only the bundled demonstration image belongs in a public preview.

**Release** Record the current deployed revision and rollback target. Publish only the chosen revision. Check the hosted root, Classic, upload, worker loading, GIF, recipe, health endpoint and cache behavior from a fresh browser. Confirm the private gallery is absent. Roll back to the recorded version if uploads, recipe reads or exports fail. Deployment and live readback are separate events.

## Next product investments

### 25. Reduce maintenance risk family by family

Move one cohesive group at a time out of the large effect file. Begin with point adjustments, then screens, film, geometry and simulation. Each family should own parameter definitions, input validation, activation rules, rendering and representative examples. Keep one public registry and static IDs. Move consumers and compare saved outputs before retiring the old path. Leave switch-only compatibility aliases and disabled 3D experiments isolated until a saved-file survey establishes their status.

### 26. Build a small personal library

**Implemented locally.** My looks saves versioned settings and redraws previews on the current image. The [feature checks](../.agents/skills/verify-imhax/features/shoot.md) cover backup, restore, simultaneous edits and batch export. The original goal follows.

Start with user-initiated import and export of favorite recipes, including optional preview thumbnails. Use new filenames and explicit duplicate handling. A saved recipe should remain useful without its source image. Add local persistence only with a clear restore and delete path. Test quota failure, private browsing and the same recipe on a very different image. Avoid accounts or cloud sync until people need the same edits across devices.

[Personal film stocks](film-stocks.md) uses the same editable, versioned library. The twelve starters can be compared on one image or across a sheet, then saved with the photographer’s adjustments. Verify blind choices, progress and counts with the [film stock checks](../.agents/skills/verify-imhax/features/film-stocks.md). A paper proof remains a separate check of actual ink and paper.

### 27. Improve suggestions through deliberate comparisons

**Implemented locally for print textures.** [Texture lab](texture-lab.md) ranks six treatments using the photo after grading. The same measurements power the assistant’s `suggest_textures` tool. Broader Pairings and visual acceptance are still open.

Compare current slot-based Pairings with a short list informed by clipped highlights, dominant colors and texture. Use the actual image locally. Show a reason such as “Adds grain without replacing the grade.” Measure how often a suggestion survives the next three edits and whether the user saves it. In a private dry run, score choices manually. Do not infer visual quality from Origami wiring frequencies or send photos to a model.

**Still photography is the current priority.** [Print room](print-room.md) implements direct comparison, linked controls, five new processes and selective edits. A pin keeps the photographer’s choice available without learning a preference from a click. Verify each round on real originals, compare reopened recipes at equal dimensions and inspect the final full-size prints. Keep the existing motion work below as history.

### 28. Extend motion where it changes the outcome

**Implemented locally for layer masks.** [Select colors, protect edges and move a mask](selection-motion.md) on a single photograph. A saved path changes which pixels receive the layer. The selected frame and its settings stay editable. The [verification recipe](../.agents/skills/verify-imhax/features/selections.md) covers layer inputs, motion and the local assistant. The next comparison is the same selection on a second photograph with different lighting.

**Implemented locally for Press Screen.** Dragging changes the spatial phase of the selected texture. Each exported stop has its own recipe. Browser playback and the Origami JavaScript definitions are covered in [the verification recipe](../.agents/skills/verify-imhax/features/texture.md). Native placement still needs an Origami Studio check.

First try one editable parameter over time. Use a bounded continuous field such as opacity. Keep randomness fixed and evaluate frames from the original at an absolute time, including scrubbing backwards. Treat discrete palette and algorithm changes as cuts. Compare a live parameter animation against the existing two-frame dissolve. Continue only if it creates visibly different intermediate detail worth the added render time. Keep the existing inexpensive dissolve available.

**Implemented locally for multi-layer motion.** [Film Studio](film-studio.md) adds a common playhead, independent timing, per-photo corrections and local subject selection. The [verification recipe](../.agents/skills/verify-imhax/features/film-studio.md) covers hardware fallback and the full handoff. The public release decision in step 24 is still open.

**Implemented locally for parameter animation.** [Motion Studio](motion-studio.md) changes values on the original image at a shared time. It also fits subjects across a shoot and accelerates eligible full-size exports. The [verification recipe](../.agents/skills/verify-imhax/features/motion-studio.md) covers timing, per-photo recovery, assistant parity and export accuracy.

### 29. Turn successful primitives into reusable tools

Offer read-only color traces to Draw for ink attribution. Let Reel Studio hold selected shots through a reroll. Let Hand Sign Cam record the first frame where an effect drifts. For each project use its own native state and one representative failing example. Keep these as proposals until the receiving project is in scope. The current change touches imHAX only.

## What would change the recommendation

- If the full-size print diverges from the editor in a way the artist dislikes, fix scale and color before adding more looks.
- If the actual phone runs out of memory, reduce working set before pursuing more GPU paths.
- If a native handoff is tedious even when it works, explore a small import helper with a version check before attempting a complete document writer.
- If a look cannot survive a second subject, keep it as a named example. Preserve reproducibility while improving the default selection.
- If users consistently want Classic, keep both routes until a side-by-side workflow review identifies the missing ability.
