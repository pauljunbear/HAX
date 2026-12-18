# imHAX for MCP

Ask a connected assistant to edit a stack, keep a favorite layer, compare looks and save a PNG. The server uses Studio’s recipe parser, composer, controls and CPU filters. It runs locally over standard input and output. No browser or web server is required.

## Set up

Use Node 22.13 or newer on macOS or Linux. Run these commands from the imHAX repository. The root install supplies the shared editor and native canvas library. Skip the first command if the app is already installed.

```sh
npm ci
npm ci --prefix mcp
mkdir -p "$HOME/Pictures/imHAX"
codex mcp add imhax -- "$(command -v node)" "$PWD/mcp/server.mjs" --root "$HOME/Pictures/imHAX"
```

Open a new Codex session. For another MCP client, choose the stdio transport with an absolute Node executable and these three arguments in order.

```json
["/absolute/path/to/imHAX/mcp/server.mjs", "--root", "/absolute/path/to/photo-workspace"]
```

Restart the client after changing the editor or server. To remove the Codex connection, run `codex mcp remove imhax`. Your files stay in place.

## Try it

Put a **copy** of a photo called `bay.jpg` in the dedicated folder, then ask your assistant to do this.

> Use imHAX to compare the original, Portra Soft and Kodachrome Summer. Pin the Portra film layer and remix the remaining effects with the neon mood, seed BAY7 and a mix of 0.7. Add that version to the contact sheet. Save the sheet as bay-proof.png and the remix as bay.json.

Open the same photo in Studio, then choose **Open** again and pick `bay.json`. Every layer remains editable. A recipe contains settings and layer order. It carries no photo or file path.

## Tool guide

| Tool               | What it does                                                                                                                                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_workspace`   | Shows up to 100 candidate JPEG, PNG and JSON filenames with sizes. Stops after scanning 500 entries.                                                                                                                 |
| `list_catalog`     | Lists effect IDs, hidden legacy filters, curated looks and moods.                                                                                                                                                    |
| `describe_effect`  | Returns controls, bounds, defaults, preset labels and remix constraints for an effect ID.                                                                                                                            |
| `get_look`         | Returns a named look as an editable recipe.                                                                                                                                                                          |
| `compose_recipe`   | Rebuilds unlocked layers from a mood, seed and wildness from 0 to 1. Returns the seed if one was generated.                                                                                                          |
| `suggest_textures` | Ranks six print textures based on light and detail in the current edit. Takes `source` and an optional `recipe`. Returns a reason and six editable `entries` ready for `render_sheet`. Reads only.                   |
| `validate_recipe`  | Checks a recipe or loads a JSON file and fills omitted settings with defaults.                                                                                                                                       |
| `edit_recipe`      | Changes one copy in a single batch. Returns the new recipe only if every edit succeeds.                                                                                                                              |
| `save_recipe`      | Writes an inline recipe as a new JSON file.                                                                                                                                                                          |
| `render_image`     | Writes a new PNG. Set `compare` to true to place the original on the left.                                                                                                                                           |
| `inspect_pixel`    | Shows a point’s color before, after every layer and after Mix. Use `source`, `recipe` and fractions `x`, `y` from the left and top. Reads only.                                                                      |
| `export_origami`   | Creates a ZIP with two PNGs, matching recipes, instructions and a JavaScript patch. Supply `source`, `end` and `output`. Optional `start` defaults to the original, `seconds` is 1–4, and `maxEdge` defaults to 640. |
| `render_sheet`     | Writes a labeled grid with the original and up to 12 looks or custom recipes.                                                                                                                                        |

Use `recipe` with an inline object or an existing JSON filename when reading. The shortest usable inline recipe specifies a version and layers. This example inverts a photo at 25% overall mix.

```json
{ "version": 1, "layers": [{ "effectId": "invert" }], "mix": 0.25 }
```

A batch uses zero-based indices in the current layer order. Each operation sees the previous operation’s result. Use `lock` with `locked: false` to unlock a layer before updating, moving or removing it.

```json
{
  "recipe": "bay.json",
  "operations": [
    { "op": "append", "layer": { "effectId": "contrast", "settings": { "value": 18 } } },
    { "op": "lock", "index": 0, "locked": true }
  ],
  "mix": 0.7
}
```

A contact sheet can combine built-in looks and saved recipes.

```json
{
  "source": "bay.jpg",
  "output": "bay-proof.png",
  "maxEdge": 640,
  "entries": [
    { "lookId": "portra-soft" },
    { "lookId": "kodachrome-summer" },
    { "name": "Neon remix", "recipe": "bay.json" }
  ]
}
```

## Compare textures

> Keep the colors in bay.json. Suggest textures for bay.jpg and show all six beside the original in bay-textures.png. Save the recommended version as bay-print.json.

Call `suggest_textures` with the photo and any existing grade. The tool checks shadows, highlights, contrast and local detail in a preview up to 720 pixels on its longest side. It includes the final mix in that preview. Each variation adds one Press Screen layer and keeps existing layers intact. Leave room for it and raise Mix above zero before comparing.

```json
{ "source": "bay.jpg", "recipe": "bay.json", "seed": "PRESS", "keepColor": true, "phase": 50 }
```

The example shows the default texture controls. A new seed varies the spacing, angle and amount. Set `keepColor` to false for colored inks. Change `phase` from 0 to 100 to move the pattern. Pass `entries` from the result to `render_sheet` with the same photo and a new output filename. Send the first entry’s `recipe` to `save_recipe` to keep the suggestion.

## Control the blend

A layer can carry a blend mode and a tone selection. Omit them to keep the normal full-frame behavior of existing recipes. The selection follows the brightness entering that layer. This example screens just the highlights.

```json
{
  "version": 1,
  "layers": [
    { "effectId": "unifiedGlow", "opacity": 0.45, "blend": "screen", "tone": "highlights" }
  ]
}
```

Ask for the [catalog](../docs/filter-catalog.md) to see legal names. To compare an exported pixel with an inspection, match the image, dimensions, recipe and decode path. Long stacks can use a smaller inspection plane to stay within the memory bound.

## Paint a local effect

Ask the assistant to apply a layer just to the subject or to protect a face from a texture. A brush mask starts empty. Each `paint` stroke reveals the effect and each `erase` stroke removes coverage. Set `inverted` to true to flip the completed mask. The layer’s opacity, tone and blend settings still apply.

This `edit_recipe` call draws a soft spot in the center of the photo on the first layer. Use `inspect_pixel` to check the result inside and outside the spot before saving.

```json
{
  "recipe": { "version": 1, "layers": [{ "effectId": "invert" }] },
  "operations": [
    {
      "op": "update",
      "index": 0,
      "mask": {
        "inverted": false,
        "strokes": [
          { "mode": "paint", "radius": 0.2, "softness": 0.6, "opacity": 1, "points": [[0.5, 0.5]] }
        ]
      }
    }
  ]
}
```

- Each point is an `[x, y]` pair from 0 to 1, measured from the left and top. A single point makes a dot. Additional points draw a connected path. The recipe keeps five decimal places.
- The radius ranges from 0.001 to 0.5 of the shorter photo edge. Softness goes from 0 for a hard edge to 1 for a fully feathered edge. Opacity goes from 0 to 1.
- An update replaces the entire mask. Omit `mask` to keep it. Use `"mask": null` in an update to restore a full-frame layer. Unlock the layer before changing it.
- Each recipe can hold up to 256 strokes and 6,144 points combined across all layers. Masked recipes save as compact JSON.

## Local file boundary

- Choose an existing, dedicated folder. The assistant sees candidate filenames, file sizes, settings and render metadata. The server returns no image bytes and makes no network requests.
- Use simple filenames directly in the folder. Links, hidden names, paths and URLs are rejected. A save always requires a new filename. The server has no delete or overwrite tool.
- Source images are JPEG or PNG up to 32 MiB, 48 megapixels and 16,384 pixels per side. Recipe files accept up to 256 KiB and 64 layers.
- A single render keeps the photo’s size up to 8 megapixels and 8,192 pixels per panel. Use `maxEdge` to reduce the longest side before applying effects. A sheet defaults to 480 pixels per photo and allows 8 megapixels total. Smaller previews can change the apparent size of grain and patterns.
- One render runs at a time. Cancel an active request or let the 45-second deadline stop it. Try a smaller size if an effect needs more time.
- PNG checksums identify the saved files. Browser and Node image decoding, resizing and color handling can differ even when the underlying effect calculations match.

## Verify

Run `npm test --prefix mcp` for a real client and server round trip with synthetic PNG and JPEG fixtures. It checks pins, exact pixels, cancellation and file protections.

Run `npm run test:effects --prefix mcp` for the longer sweep. It starts one render per configured effect and checks each PNG against Studio’s CPU path on the same fixed gradient. Keep the checkout unchanged during this run.
