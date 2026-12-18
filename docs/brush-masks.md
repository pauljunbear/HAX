# Paint part of an effect

## Product brief

An editor wants to give a building a print texture while keeping a face natural. They need to see where the effect lands, extend the same shape to a color adjustment and change either effect later. The source stays intact. A saved look, a full-size still, a contact sheet and a texture animation must all carry that selection.

For color selection, edge protection and animated masks, see [Move the effect](selection-motion.md).

## Using a mask

1. Start with a visible layer and open its brush. **Paint** reveals the effect on a clean mask. Start with **Erase** to show the whole effect and brush it away. Changing tools before the first mark does not spend an undo step.
2. Set diameter, softness and strength. Zoom up to 8× and use the hand to move around. A click makes one round mark. Drag for a continuous stroke. A soft edge fades into the layer below.
3. **Overlay** shows coverage in orange. **Mask** shows full coverage in white and no coverage in black. **Result** shows the photograph. In the middle of a stack, look for the temporary orange selection while dragging. Release to see the effects above it recalculated.
4. **Invert** swaps inside and outside. Paint still reveals and Erase still hides. **Clear** starts over. Undo and redo work inside the editor. Escape or Cancel discards the draft.
5. **Apply mask** commits one edit to the main history. The brush lights up. Select another layer and use **Copy mask from…** to reuse the shape. Each copy can change independently. **Remove mask** restores the whole effect in one undoable edit.
6. In Texture lab, update an eligible final Press Screen to keep the shape across all 21 phases. A locked, hidden, blended or tone-limited screen stays in the base when adding another print. For a different photo, review alignment before exporting the batch.

Keyboard users can focus the photo, move with the arrow keys and stamp with Enter or Space. Shift moves in larger steps. B selects Paint, E selects Erase, and the bracket keys adjust diameter. Use Cmd or Ctrl with Z to undo. Add Shift to redo.

## Data and rendering

A Studio v1 layer may include an optional `mask`. The ordered strokes store fractional coordinates from the left and top. Coordinates round to five decimal places. Radius uses the shorter image edge. For instance a 20% diameter is a 0.1 radius, or 160 pixels on a 2,400 × 1,600 image. The same fractional center is used at every resolution. Changing the aspect ratio can move the shape relative to a subject. There is no automatic subject tracking.

Each stroke paints or erases once per covered pixel, including self-intersections. Softness controls the falloff and strength controls the maximum change. Inversion complements the finished 8-bit coverage. The mask mixes each fully composited result with its input, including alpha. Overall Mix is applied once at the end. Later effects can sample nearby pixels and change results outside the mask. A mask limits its own layer.

The last visible layer reuses its before and after pixels while painting. The dialog retains one previous mask buffer for appended marks. Branches and replacement masks invalidate that buffer. Earlier layers trigger a new render of the dependent stack on release. The normal preview uses up to 1,440 pixels along the long edge. Enable **Full res** before opening the brush to work at source resolution on eligible photos.

A recipe can carry 256 strokes and 6,144 points in total, including hidden layers and independent copies. Oversized strokes and copies are rejected as a whole. JSON exports containing masks use compact formatting. The existing 256 KiB import ceiling remains. Save the settings and source separately. Exact geometry in a recipe may reveal the outline of a subject.

## Acceptance and recovery

The [mask checks](../.agents/skills/verify-imhax/features/masks.md) cover the editor, the [local assistant](../mcp/README.md), saved versions and export. Scope is Studio and the shared CPU renderer. Classic has its own controls. Native Origami placement and creative review require separate checks.

Use editor Undo for one applied change. Back up My looks and export masked recipes before switching to an older build. Older v1 clients reject the new field. Use a separate profile for rollback, preserve the current backup and restart the MCP client when changing server versions. To create a copy compatible with an older editor, remove each mask and export under a new name. That copy applies those layers across the whole image.
