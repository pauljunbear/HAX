# Motion Studio

Follow [Studio setup](studio.md) and [Film Studio](film-studio.md). Use private copies, a disposable browser profile and new evidence directories outside Git. Record the production build ID, input and script hashes, browser, hardware and actual renderer used. See the [workflow](../../../../docs/motion-studio.md).

## Fit a shoot

- Include portraits, a tiny face and a photo without a face. Start with two uses of the same named subject. Exclude a frame and hand-correct another. Record thumbnails and file hashes before fitting.
- Start **Fit subjects**. Cancel mid-run using Escape. Check focus returns to the button, the sheet stays open and no partial changes appear. Rerun and check one request per eligible photo per distinct label. Preserve exclusions, manual edits and non-subject mask fields. Verify review badges for misses and small shapes. Inspect overlays. Record real model results separately from controlled responses in `cypress/e2e/refit.cy.ts`.
- Compare every PNG with the inspected frame and each recipe with the intended layers. Misses retain the previous mask. **Exclude review** should remove the flagged pairs from the ZIP. Reselect, correct another mask and undo fitting. Check that only the automatic edits revert. Recheck original file hashes. Repeat cancel and focus in Firefox, Chromium and WebKit at narrow and desktop sizes.

## Keyframes and delivery

- Try a single Invert layer without a mask. Add an opacity fade. Scrub in both directions. Move a diamond by pointer and by keyboard. Check the selected key at 55%, delete it, remove the track, undo and reopen. Import a key between sampled positions and visit it with the next-key action. Confirm the precise time survives.
- Add two moving masks and two color tracks. Check a midpoint against independent per-channel math. Verify an integer control stays integral, a named choice holds until the next key, and stale frames never replace a newer seek. Check focus, track scrolling, keyboard access, and portrait and landscape layouts. Apply, undo, restore and save a still and recipe.
- Compare all 21 sampled canvases with the HTML player's pixels and each corresponding cell in the Origami sheet. Compare the numbered JSON files with `timeline_frame` from a fresh assistant process. Verify the still after reimport and compare the assistant's PNG from identical decoded source pixels. Check playback timing and GIF separately. Record any physical device or native patch testing separately.

## Full-size outputs

Use the same production build and image in two clean profiles. Before loading Studio in the reference profile set `localStorage.setItem('hax:gpu','0')`. Leave the other on automatic. Include a multi-tile soft selection with a partial blend, unmasked point transforms, transparency and an unsupported effect. Check actual worker replies. Compare decoded pixels across profiles for PNG, JPEG, sheet ZIP members and contact prints. Test cancellation and immediate reuse. Simulate lost context after a completed tile and verify the entire result against the CPU, including already processed pixels. Confirm a deliberately incorrect comparison fails.

For timing, warm both arms then alternate order within pairs. Measure click through finished download. Report size, stack, machine, browser, number of pairs, median and range. Separate worker-only time, file encoding and download. Limit conclusions to the measured combination.
