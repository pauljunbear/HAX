# Print room

Compare ink, paper and light on one photograph. Keep the best treatment as editable layers and export at the original dimensions. A successful print can be reopened from the same photo and its recipe, with the same pixels. A rejected experiment must leave the previous edit intact.

## Try three prints

1. Open a photograph in Studio and choose **Print room**. **Start from → Current edit** keeps the existing layers underneath. **Original photo** replaces them when you apply. Check the starting point if your current mix is zero.
2. On a portrait, try **Violet wash**. **Purple ink** separates the plates. **Impression** moves the plates apart, adds grain and brings out cuts in shadows. Pin that print, try **Silver Reversal**, then compare. **Recall** restores the pinned settings while the room is open.
3. On a street scene, try **Petrol blue**. Inspect the reflections. Reduce the light effect if it distracts from the people.
4. On architecture, try **Citron**. **Line weight** changes the tone curve, line density and carving together. **Bend** changes angle and flow. Compare the silhouette with the original.
5. Try a finishing effect at low opacity. **Apply print** creates ordinary layers. Change a single layer, mask it or undo the whole print in one step. Export a PNG and an editable recipe. Reopen the original photo first, then its recipe.

Eight combinations share five new processes with the individual prints. Dye Transfer adjusts separate dye curves. Cross Screen draws rays from highlights. Silver Reversal turns part of the tone scale back toward black. Overprint offsets colored plates. Linocut follows image contours with carved lines. These are creative interpretations. They do not predict chemistry, physical paper color or print calibration.

## Keep the effect where it belongs

Open the brush for a layer. Select a brightness range or drag a linear, radial or band gradient into place. Feather softens the boundary. For example, choose midtones and a radial gradient to keep the center of a portrait colorful without changing the brightest areas. Inspect the overlay and clean up with the brush.

A subject and sampled colors add areas together. Brightness and gradient narrow the result. Paint or erase last, then invert if needed. Changing the subject or depth replaces that saved shape. The other selections remain. Recompute shapes that depend on the scene when switching photographs.

The optional local depth model estimates near, middle and far regions within a single photograph. It cannot measure distance. Inspect hair, windows and overlapping edges at full size. A saved shape renders offline and may be smaller than the original. See [local subject setup](film-studio.md#local-subject-setup). To create new depth selections, also cache the processor, config and weights of [Depth Anything V2 Small](https://huggingface.co/depth-anything/Depth-Anything-V2-Small-hf/tree/5426e4f0f36572d16453bbda7a8389317b1bef99) at the revision used in [the local selector](../scripts/select_subject.py). Subject search and depth have separate weights. Neither downloads weights on demand.

## How the controls work

The editor adapts two ideas from Origami. [Progress and Transition](studio-audit.md) map one slider position onto several ranges, including reversed ranges. [Sample and Hold](https://github.com/facebookincubator/origami-oss/blob/0a88a5f19cb017eef2fa201233d37f77322b09ae/xplat/diamond/Engine/Engine/builtins/SampleHoldPatch.h) inspired the pinned comparison. The [print definitions](../src/lib/printRoom.ts) implement these ideas in TypeScript. After applying, the recipe stores the individual layers. Pin state and linked controls stay in the dialog. No native Origami runtime is required.

While dragging, only the latest waiting preview runs after the active one. Four recent renders fit in a cache of at most 32 MiB for the 1,440-pixel preview. That bound applies to the cached pixels alone. Review the full-size export for fine lines, grain and mask edges.

See [assistant examples](../mcp/README.md#make-a-still-print) and [verification](../.agents/skills/verify-imhax/features/print-room.md).
