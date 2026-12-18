# Motion Studio

## Product brief

A photographer can develop a look on one frame, fit its selections to a shoot and animate the effect itself. The still, interactive player, Origami kit and local assistant should agree at each sampled time. Original files stay intact. A bad selection should be easy to spot, leave out or correct.

## Change a color over time

1. Open a photo, add **Gradient Map** and open **Timeline**. A single visible layer with a nonzero overall mix works. A mask is optional.
2. Choose **Effect**, pick the layer and select **Mid Color**. Move to the beginning, choose a blue and add a key if the diamond is empty. Move halfway, choose green, then finish on magenta. Changing the value in this panel records a key at the playhead.
3. Press Play. **Linear** changes at a steady rate. **Smooth** slows down near each key. **Hold** jumps at the next key. Colors blend each red, green and blue channel separately. Choices such as algorithms and seeds stay fixed until the next key.
4. Drag a diamond or focus it and use the arrow keys. Use the arrows beside **Add key** to visit exact keys. Delete one key or choose **Remove** to freeze the current value. Try **Pulse** on a new opacity track. Add [mask motion](film-studio.md#make-a-light-pass-across-a-photo) to move the changing color across the photo.
5. Choose **Apply timeline**. Undo takes you back to the previous edit. Save the editable recipe and the original photo together. Reopening the recipe restores the playhead and tracks. A later edit to a keyed control updates the current position.

A layer can hold up to 16 effect tracks with up to 21 keys each. The recipe allows 40 KiB of animation data. Imported keys can sit between playback samples. The player and Origami sheet use 21 positions from 0% through 100% in 5% steps. Align a short flash with one of these positions. A small integer range or a held choice can produce repeated frames.

Use the HTML download for offline playback. Use the Origami ZIP for a JavaScript patch, the image sheet and a recipe for each position. Both use images up to 720 pixels on the long edge. Apply a position and export a PNG for a full-size still. See [assistant examples](../mcp/README.md) for creating keys and rendering from the same recipe. Older clients may reject the optional animation data.

## Fit a selection to a shoot

Start with [local subject setup](film-studio.md#local-subject-setup). Apply a subject mask to a visible layer. In **Sheet**, include the photos you want, then choose **Fit subjects**. Studio searches each included original once per distinct label and reuses the shape on matching layers. It preserves individual mask edits and skips existing fits. **Cancel fitting** discards the pending run.

**Review** marks a missed search or a selection covering less than 0.25% of the image before feather, strokes or inversion. This is an area check. It cannot tell if the model chose the right subject. A miss leaves the shared selection in place, which can put the effect in the wrong spot. Inspect the photo, adjust the mask by hand or choose **Exclude review** to leave flagged photos out of the export. Check the remaining photos too.

**Undo fitting** rolls back the latest fitted shapes and keeps subsequent hand corrections. Export the selected photos with JSON to keep per-photo edits. The shared recipe alone cannot restore the shoot.

## Full-size export

Studio can combine Brightness, Contrast, Exposure, Invert, Posterize and Tone Curve into tables of output colors where the channels are independent. Eligible masked edits can run in small tiles on the graphics processor after a pixel check. If that fails, the normal renderer finishes the work. This applies to eligible browser still and sheet exports. The assistant uses the reference renderer. A filter that reads nearby pixels needs its own processing.

See [Motion Studio verification](../.agents/skills/verify-imhax/features/motion-studio.md) for checks covering a shoot, an animation round trip and a large export.
