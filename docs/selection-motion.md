# Select a color, protect an edge and move the effect

## Product brief

A photographer wants the warm storefront to stay in color, the street to turn gray and a strip of light to travel over both. The important part is keeping the photo, the shape and the look independently editable. One Studio mask can start with sampled colors, take local corrections, then move or grow. A saved look retains all three.

## Make the selection

1. Add Grayscale, then open its brush. Choose **Color** or press **I**. Input shows the photo just before Grayscale. Select the red wall or use one of the suggested swatches. Result shows all layers. Press **Input** again to inspect a second color.
2. Add up to eight distinct samples. **Replace** starts a new set on the next pick. Click a sampled chip to remove it. Tolerance widens the color range. Falloff softens its boundary. Use **Mask** to see coverage and **Invert** to leave the selected colors untouched by Grayscale.
3. Choose Paint or Erase. Turn on **Protect edges** and begin inside the area to change. Stronger protection stops at smaller color changes. Each stroke follows connected pixels inside its brush footprint. Start a new stroke across a gap. Paint always reveals, even on an inverted mask.
4. Choose **Apply mask** for a still or **Animate mask** to try motion before committing. Cancel in motion returns to the draft. Cancel in the brush discards that draft. Applying either change takes one Studio undo.

For a keyboard pick, focus the photo, move with arrows and press Enter. Shift takes larger steps. B switches to Paint and E switches to Erase. Undo in the brush works on individual edits, including a single drag of a range control.

## Move the selection

Drag the preview to place the end, or choose a direction and adjust Horizontal, Vertical and Scale. Start and End jump to either extreme. Scrub to a favorite frame. **Apply motion** saves that frame with the path. **Download** saves the whole loop, even when another frame is showing.

The photo stays still. The selection moves out and back over one to four seconds. Motion can carry a sampled color's shape across other colors. It does not follow a moving person. Reopen the brush to change the starting shape without losing the path. **Remove motion** keeps the selection at the start. **Remove mask** restores the effect across the photo.

Interactive HTML runs offline. GIF is a loop with a limited color palette. The Origami ZIP includes 21 frames at 5% intervals, one editable recipe per frame, the image atlas, a patch and wiring instructions. Motion exports use a long edge of up to 720 pixels. To make a larger still, load the frame recipe on the same source and export a PNG. The source remains separate.

## Accuracy and cost

- The normal editing preview uses a long edge of up to 1,440 pixels. Small color patterns can merge at that size. For exact picks, turn on **Full res** in Studio before opening the brush. This option appears for larger previews up to 8 megapixels and 8,192 pixels per side. Export evaluates each selection at output size. Recheck fine edges after changing photo or resolution.
- Up to five suggested colors come from visible pixels spread across the image and sorted by brightness. The picker reads the input to the target layer. Color distance uses OKLab, a color space that approximates how people see differences. Fully transparent pixels cannot start a selection.
- The renderer combines color coverage with strokes in order, transforms the shape around the photo center, then applies inversion. A copy resolves its colors and edges against the new layer. Changing a preceding effect can change the selection.
- The brush reuses color distances while adjusting the two range controls. Full-size exports evaluate colors without retaining a distance buffer. A final effect reuses its filtered and unfiltered images across all positions. Editing a middle layer recomputes dependent layers. The player prioritizes the visible position and fills in the other frames after dragging settles.

## Compatibility and recovery

Unchanged brush recipes still work. New optional v1 fields are `mask.color`, `mask.motion` and per-stroke `edge`. Save the source and a copy of the recipe before opening older clients. Older readers can reject these fields. An editable recipe contains positions and sampled colors. Treat it as part of the private project.

The [local assistant](../mcp/README.md) can sample a color, edit a path and write an Origami kit. Reconnect the client after upgrading the server. The [verification guide](../.agents/skills/verify-imhax/features/selections.md) covers pixel checks, history, layout and export. Native Origami playback and creative review are separate checks.
