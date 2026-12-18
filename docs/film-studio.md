# One look, different photographs

## Product brief

An editor should be able to grade a set together, fix a single face and animate two treatments without rebuilding the stack. The original photos stay untouched. Each exported photo carries its own editable settings. Another editor can reproduce the same selection without running the model again.

## Fit the look to each frame

1. Open a photograph and add an effect. Open its brush and choose **Subject** on the local Studio server. Choose **Faces**, **People**, **Sky**, **Buildings**, **Trees**, **Cars** or describe something else. A short noun such as “bicycle” works well.
2. Check **Overlay** and **Result**. A search can find several matches. **Invert** protects them from the effect. **Feather** softens the edge. Paint and erase to correct details, especially glasses, hair, small faces and gaps between buildings.
3. Choose **Apply mask**, then open **Sheet** and add the rest of the shoot. The shared mask stays in the same place on each photo. On a different composition, open the frame, choose the layer under **This photo**, then **Edit mask → Find again**. Apply to change only this photo. The asterisk marks a customized layer.
4. **Use shared** restores the shared version on this layer. Removing the mask in the brush instead applies the effect across that whole frame. A custom mask moves with its layer when reordered. Replacing the entire look starts a new set of layers.
5. Choose **PNG + JSON** or **JPEG + JSON** before leaving the session. Each numbered pair contains the result and the recipe for that photo. A saved shared look does not back up the sheet or its separate corrections.

A new search reads the original photo. It replaces the saved subject shape and preserves the feather, sampled colors, strokes, inversion and motion. The color picker reads the image entering that layer. The two selections are combined, then strokes add or remove coverage. Invert reverses the final selection. Search can miss objects. An empty result leaves the previous selection intact.

## Make a light pass across a photo

Apply masks on two visible layers. Open **Timeline** above the layers. Choose each track and add motion. Set its horizontal and vertical travel and end scale. **Together** aligns the tracks. **Stagger** overlaps neighboring moves by half their length. Drag a bar to shift it or drag its ends to trim. The timing sliders provide the same controls. A track holds its start and end outside its interval.

Play or scrub, then **Apply timeline** to keep the chosen frame and timing in a single undoable edit. Download interactive HTML for an offline player, a looping GIF for a quick review, or an Origami kit for the patch, wiring instructions, image sheet and editable recipes. The player and kit use 21 positions over the forward path, up to 720 pixels on the longest side. The loop travels out and back in one to four seconds. GIF reduces colors. Use the editor's still export for a full-resolution image.

## Local subject setup

The subject finder is optional. Follow the [local photo study instructions](../README.md) and run the review server. It listens on this machine at port 4317. The browser sends a preview up to 1,008 pixels on its longest side to that local process when you request a selection. The process uses an offline Python model, accepts one search at a time and releases it after 90 idle seconds. The first search can take longer and requires several GB of memory. **Stop** cancels a search.

Use a Python interpreter with PyTorch, Transformers with SAM 3 support, Pillow and NumPy. A local test used Python 3.11, PyTorch 2.10.0, Transformers 5.8.0, Pillow 12.1.0 and NumPy 2.2.2. Supply your own authorized, cached `facebook/sam3` weights and processor. Set `IMHAX_PYTHON` to the absolute interpreter path in the environment of the review server or assistant if `python3` is unsuitable. Model downloads are disabled. No weights or private photos ship in the repository.

The mask stores a compressed grayscale image up to 768 pixels on its longest side. Complex outlines may be smaller to fit the recipe budget. Fine edges need a visual check. The label and outline travel with a shared recipe. A stored shape works even where search is unavailable. Older version 1 masks remain readable. Use an updated client for the new optional fields.

## Preview accuracy

Brightness, Contrast, Exposure, Invert, Posterize and Tone Curve can combine consecutive independent channel edits into a small table of output values. A large soft selection can use WebGL2 after a pixel check. The first preview, smaller edits and unsupported hardware can use the CPU. The renderer falls back if the graphics context is lost. Edits involving other channels or tonal ranges keep their original processing. Eligible [full-size Studio exports](motion-studio.md#full-size-export) can also use acceleration. The [local assistant](../mcp/README.md) uses the CPU reference path.

See [repeatable checks](../.agents/skills/verify-imhax/features/film-studio.md) for selection, timing, export and performance evidence.
