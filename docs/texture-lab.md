# Texture lab

[PAU-472](https://linear.app/pauljun/issue/PAU-472) addresses a specific limit of Remix. A photographer who likes the color of a print should be able to explore its surface without rebuilding the grade. Start with the current photo. Show real ink patterns on it, recommend one from its tones and detail, then let the photographer move the ink and take it away as an editable look, a loop or an interactive piece.

## Product contract

- From Layers, open Texture lab. Start with the existing recipe, including master mix, hidden layers and locks. Reopen a compatible final Press Screen for revision. Never silently change a locked adjustment. Cancel leaves history untouched. Apply is a single undo step.
- Offer six close-up proofs. Explain the suggested one. Shuffle makes another set. Keep color defaults on. The screen changes lightness while preserving hue where color is present. At the darkest and lightest marks the available saturation decreases. Unlock for colored inks.
- Let the photographer compare, adjust amount, density and angle, and drag through the motion. Support keyboard control. Open paused. Render the pattern at each position and play a smooth back-and-forth clock.
- Keep the original photo local. Apply an ordinary layer with editable settings at the current phase. Support My looks, sheets, full-size photo export and the assistant. Provide a self-contained interactive file, a looping GIF and an Origami handoff with portable settings.
- Keep the familiar Remix, transition, export and history controls. No new account or hosted service.

## Engineering and evidence

Use the existing recipe validator and rendering pipeline. Normalize pattern spacing by long edge. Reuse the grade across frames. Limit motion output to a 720-pixel long edge and 21 samples, so one square sequence occupies at most 41.6 MiB of raw RGBA frames. The editor continues to use the source dimensions for final stills. The existing two-look Loop remains a dissolve.

The lab samples the current grade for shadows, highlights, contrast and neighboring brightness changes. These rules choose a starting point and leave all six treatments available. No model or remote processing is needed. The lock operates at the Press Screen layer. The master Mix control still blends the final result with the original. Standard print adjustments can still change the overall impression of color.

Interactive HTML stores a lossless image sheet inside the page. It can be several megabytes. The Origami ZIP includes the same sheet and a JavaScript patch that positions it in a clipped group. Follow the included guide to connect Time or a gesture. The receiving app plays rendered positions. Change texture settings in imHAX and export again for a new treatment. The saved still recipe records the chosen phase. Playback duration belongs to the motion export.

[Run the verification recipe](../.agents/skills/verify-imhax/features/texture.md) for current behavior, browser targets, offline output, patch validation and remaining native checks. Human print and motion review is a separate decision.
