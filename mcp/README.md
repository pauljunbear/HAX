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

| Tool                 | What it does                                                                                                                                                                                                         |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_workspace`     | Shows up to 100 candidate JPEG, PNG and JSON filenames with sizes. Stops after scanning 500 entries.                                                                                                                 |
| `list_catalog`       | Lists effect IDs, hidden legacy filters, curated looks, starter film stocks and moods.                                                                                                                               |
| `describe_effect`    | Returns controls, bounds, defaults, preset labels and remix constraints for an effect ID.                                                                                                                            |
| `develop_shoot`      | Meters one to ten photos. Returns editable print recipes from an optional taste profile or one base recipe. Reads local files only.                                                                                  |
| `get_look`           | Returns a named look or starter film stock as an editable recipe.                                                                                                                                                    |
| `compose_recipe`     | Rebuilds unlocked layers from a mood, seed and wildness from 0 to 1. Returns the seed if one was generated.                                                                                                          |
| `print_recipe`       | Lists still treatments or creates editable layers with linked controls and an optional finish.                                                                                                                       |
| `suggest_textures`   | Ranks six print textures based on light and detail in the current edit. Takes `source` and an optional `recipe`. Returns a reason and six editable `entries` ready for `render_sheet`. Reads only.                   |
| `validate_recipe`    | Checks a recipe or loads a JSON file and fills omitted settings with defaults.                                                                                                                                       |
| `edit_recipe`        | Changes one copy in a single batch. Returns the new recipe only if every edit succeeds.                                                                                                                              |
| `save_recipe`        | Writes an inline recipe as a new JSON file.                                                                                                                                                                          |
| `render_image`       | Writes a new PNG. Set `compare` to true to place the original on the left.                                                                                                                                           |
| `select_subject`     | Finds a subject on a local image and returns a recipe with a reusable selection. Requires a locally cached model.                                                                                                    |
| `timeline_frame`     | Scrubs effect values, layer opacity and moving masks together. Returns the recipe.                                                                                                                                   |
| `export_timeline`    | Creates an Origami ZIP with 21 frames and their recipes. Supports effect keyframes, moving masks or both.                                                                                                            |
| `sample_color_mask`  | Selects a color entering one layer. Returns the RGB sample and an updated recipe. Reads only.                                                                                                                        |
| `inspect_pixel`      | Shows a point’s color before, after every layer and after Mix. Use `source`, `recipe` and fractions `x`, `y` from the left and top. Reads only.                                                                      |
| `export_origami`     | Creates a ZIP with two PNGs, matching recipes, instructions and a JavaScript patch. Supply `source`, `end` and `output`. Optional `start` defaults to the original, `seconds` is 1–4, and `maxEdge` defaults to 640. |
| `export_mask_motion` | Creates an Origami ZIP with 21 frames of one moving selection, a JavaScript patch, wiring instructions and editable recipes.                                                                                         |
| `render_sheet`       | Writes a labeled grid with the original and up to 12 looks or custom recipes.                                                                                                                                        |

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

## Develop a shoot

To start from personal choices, reveal a blind comparison in Studio, choose **Learn from these picks**, then **All stocks → My taste → Details → Export taste**. Put the exported profile and photos in the dedicated assistant workspace. The tool never reads browser storage. Use the actual file names in your folder.

```json
{
  "sources": ["window.jpg", "pavement.png"],
  "profile": "taste.json",
  "limit": 3
}
```

Call `develop_shoot` with those arguments. Pass each result's `source` and `entries` to `render_sheet` and choose a new output PNG. Pass a selected entry's `recipe` to `render_image` or `save_recipe`. The profile includes personal stock names, recipe settings and counts. Clear it from the workspace when you no longer want it available there.

- Use either a profile file or a `recipe` (inline or file). Omitting both starts from the original.
- Profile choices need more picks than losses. The default limit is three suggestions and the maximum is six. A saved personal finish takes precedence unless you explicitly choose a finish. Check `picks` for the effective finish and version.
- `Metered` adapts to each source. `Pearl`, `Ember` and `Slate` set fixed values. A replacement updates the last editable plain Darkroom Print layer. A locked, hidden or selective layer remains intact.
- The tool checks filenames, profile size and recipe limits before returning. Split large shoots or complex recipes into smaller groups. It writes no files. Restart an older assistant connection to refresh its list of tools.

## Work with film stocks

Read `stocks` from `list_catalog`, then pass a returned `lookId` to `get_look`. For example, `{"lookId":"film-linen"}` returns a name, description in `blurb` and a standard Studio recipe. Use the recipe with `render_image`, or pass the ID to `render_sheet`. To work with a personal variation, export its individual recipe from [Stocks](../docs/film-stocks.md) and put that JSON in the assistant workspace. Browser library data and comparison choices stay in the browser.

## Make a still print

Call `print_recipe` with `{}` to list 13 treatments, their two control names and the five finishing effects. For Violet wash with a soft silver finish, send the following.

```json
{
  "printId": "violet",
  "first": 92,
  "second": 50,
  "finish": { "effectId": "silverPrint", "opacity": 0.32, "blend": "soft-light" }
}
```

Each dial takes an integer from 0 to 100 and defaults to 50. Optional `recipe` keeps existing layers underneath. Raise a zero mix before appending. Pass the returned `{name, recipe}` to `render_sheet` as one of up to 12 entries. See [Print room](../docs/print-room.md) for the visual controls and local depth setup.

A layer mask may include `luma` with `low`, `high` and `feather` from 0 to 1. Keep low at or below high. The optional `gradient` has a `kind` of `linear`, `radial` or `band`, center `x` and `y` and `feather` from 0 to 1, `angle` from −180 to 180 degrees and `radius` from 0.01 to 1.5 times the shorter edge. These narrow the union of color and subject before paint, erase and inversion. With local depth weights installed, pass `Depth near`, `Depth middle` or `Depth far` as the exact `label` of `select_subject` to replace the subject shape with an estimated depth range.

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

## Animate an effect

Use `describe_effect` for setting IDs and ranges. Give a layer an `animation` in an inline recipe, an `append` or an `update`. A key sets a control's value at a particular time. Zero marks the start and one marks the end. The layer's `animation.at` selects the still to show.

This `edit_recipe` request brightens a photo, then eases back to its original brightness. It starts halfway through the sequence. No mask is needed.

```json
{
  "recipe": { "version": 1, "layers": [{ "effectId": "brightness" }] },
  "operations": [
    {
      "op": "update",
      "index": 0,
      "animation": {
        "at": 0.5,
        "tracks": [
          {
            "setting": "value",
            "easing": "smooth",
            "keys": [
              { "at": 0, "value": 0 },
              { "at": 0.5, "value": 30 },
              { "at": 1, "value": 0 }
            ]
          }
        ]
      }
    }
  ]
}
```

- Use one track per setting. Use `$opacity` for the entire layer, from 0 to 1. An effect's own `opacity` setting is separate.
- Supply 1–21 keys in increasing time order. Each layer allows up to 16 tracks. The whole recipe has a 40 KiB animation budget.
- `linear` moves at a constant rate. `smooth` slows at each key. `hold` keeps the previous value until the next key. Discrete controls such as Bayer matrix size always hold.
- Pass the returned recipe to `timeline_frame` with `at` between 0 and 1. Changing a keyed control through `edit_recipe` now records its new value at that position. Setting `animation` explicitly replaces the layer's tracks. Setting it to `null` freezes the current values and removes all effect tracks on that layer. Mask motion stays independent.
- Use `render_image` to print a still or `export_timeline` to export the whole sequence. The kit samples every 5%, so align a brief accent with a sample to keep it visible. Use an updated Studio or assistant to open recipes containing `animation`.

## Fit a subject and scrub multiple tracks

Use [the local model setup](../docs/film-studio.md#local-subject-setup) for new searches. Call `select_subject` with `source`, `recipe`, a zero-based layer `index` and a short `label` such as `face`. It returns a new recipe. Searching again on a second photo replaces the shape and keeps strokes, feather, color, inversion and motion. Reusing a resolved shape requires no model. It stays in the same position until another search.

Use the `motion` operation in `edit_recipe` for each path. Optional `start` and `end` lie between 0 and 1. Start must precede end. For example, use 0 to 0.75 for the first track and 0.25 to 1 for the second. Call `timeline_frame` with `recipe` and `at` from 0 to 1. Each track holds outside its interval. Pass the returned recipe to `render_image` for a still.

Call `export_timeline` with the original or scrubbed recipe and a fresh output name. The kit covers the full motion. The [single-mask controls](../docs/selection-motion.md) still work.

```json
{ "source": "street.png", "recipe": "lights.json", "output": "lights.zip", "seconds": 3 }
```

## Paint a local effect

Ask the assistant to apply a layer just to the subject or to protect a face from a texture. A mask starts with matching colors or an empty selection. Each `paint` stroke reveals the effect and each `erase` stroke removes coverage. Motion moves the finished selection. Set `inverted` to true to flip the result after motion. The layer’s opacity, tone and blend settings still apply.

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
- An optional `edge` value controls how closely a stroke follows boundaries. Start on the side you want to paint or erase. Use 0 for a free brush or 1 for the strongest guidance.
- An update replaces the entire mask. Omit `mask` to keep it. Use `"mask": null` in an update to restore a full-frame layer. Unlock the layer before changing it.
- Each recipe can hold up to 256 strokes and 6,144 points combined across all layers. Masked recipes save as compact JSON.

## Select a color

Use `sample_color_mask` to pick the sky or a shade of paint. The example inverts matching colors on the first layer. Coordinates run from 0 to 1 from the left and top.

```json
{
  "source": "bay.jpg",
  "recipe": { "version": 1, "layers": [{ "effectId": "invert" }] },
  "index": 0,
  "x": 0.36,
  "y": 0.42,
  "tolerance": 0.32,
  "softness": 0.4,
  "maxEdge": 720
}
```

The sampler applies earlier visible layers before reading the pixel. It skips the selected layer, later layers and overall Mix. A fully transparent pixel cannot be sampled. The result includes `sample` as three RGB integers from 0 to 255, pixel coordinates, dimensions and an editable `recipe`. Pass that recipe to `render_image` or use `save_recipe` to keep it as `bay-selected.json`. Match `maxEdge` across sampling and rendering for exact color picks. Sampling defaults to 1440.

By default a pick replaces the color samples and keeps strokes, motion and any existing selection’s inversion. Set `append` to true to add another color, up to eight distinct samples. Both controls range from 0 to 1. Raise `tolerance` to include more colors and `softness` to smooth the transition. Omitted controls keep their previous values or use the defaults shown above.

## Move a selection in Origami

Use `edit_recipe` to set a path on a layer with a selection. This example moves it right by a quarter of the image width, up by a tenth of its height and enlarges it by 20%. The still preview shows the halfway point.

```json
{
  "recipe": "bay-selected.json",
  "operations": [
    {
      "op": "motion",
      "index": 0,
      "motion": { "x": 0.25, "y": -0.1, "scale": 1.2, "progress": 0.5 }
    }
  ]
}
```

Both offsets range from −1 to 1. Scale ranges from 0.25 to 3 around the image center. Progress runs from 0 to 1. Use `"motion": null` in this operation to clear the path while keeping the selection.

Save the returned recipe as `bay-moving.json`, then call `export_mask_motion`. Choose a visible layer with a change in position or scale. Raise the layer opacity and Mix above zero.

```json
{
  "source": "bay.jpg",
  "recipe": "bay-moving.json",
  "index": 0,
  "output": "bay-motion.zip",
  "seconds": 2,
  "maxEdge": 720
}
```

Each frame has a longest side of up to 720 pixels. Choose 1–4 whole seconds. The ZIP always covers the full path in 5% steps regardless of the still preview. Follow `README.txt` to wire `Press.js` and `Press.png` in Origami. To edit a frame in Studio, reopen the same photo and load its matching recipe from `Recipes/000.json` through `Recipes/100.json`.

## Local file boundary

- Choose an existing, dedicated folder. The assistant sees candidate filenames, file sizes, settings, sampled colors and render metadata. The server returns no image bytes and makes no network requests.
- Use simple filenames directly in the folder. Links, hidden names, paths and URLs are rejected. A save always requires a new filename. The server has no delete or overwrite tool.
- Source images are JPEG or PNG up to 32 MiB, 48 megapixels and 16,384 pixels per side. Recipe files accept up to 256 KiB and 64 layers.
- A single render keeps the photo’s size up to 8 megapixels and 8,192 pixels per panel. Use `maxEdge` to reduce the longest side before applying effects. A sheet defaults to 480 pixels per photo and allows 8 megapixels total. Smaller previews can change the apparent size of grain and patterns.
- One render runs at a time. Cancel an active request or let the 45-second deadline stop it. Try a smaller size if an effect needs more time.
- PNG checksums identify the saved files. Browser and Node image decoding, resizing and color handling can differ even when the underlying effect calculations match.

## Verify

Run `npm test --prefix mcp` for a real client and server round trip with synthetic PNG and JPEG fixtures. It checks pins, exact pixels, cancellation and file protections.

Run `npm run test:effects --prefix mcp` for the longer sweep. It starts one render per configured effect and checks each PNG against Studio’s CPU path on the same fixed gradient. Keep the checkout unchanged during this run.

## Use a personal print

Export the profile from **Stocks → My print** in Studio. Place the file in your assistant workspace alongside a photo. Call `develop_shoot` with the actual filenames.

```json
{
  "sources": ["photo.png"],
  "printProfile": "my-print.json"
}
```

The four preferences adapt to each source, measured at up to 2,400 pixels. Pass an optional recipe or stock preference file (`profile`) to choose the starting layers. The print profile replaces an editable final print and respects locked or masked layers. Omit the fixed `finish` option when using a print profile. Use the returned recipe with `render_image` to write a file. Older assistant connections need to reconnect to load the extended schema.

## Compare three stocks on the same photos

Use `develop_shoot` with `collection` set to `true`. The assistant reads the light in each source at up to 2,400 pixels on the long side and returns three editable recipes. Contact keeps the original light, Window opens the shadows, and Afterlight deepens the middle tones and adds grain. Monochrome frames keep neutral paper and shadows.

```json
{
  "sources": ["street.png", "portrait.jpg"],
  "collection": true,
  "printProfile": "my-print.json"
}
```

Without `printProfile`, the three stocks use the light in each photo alone. Omit `profile`, `recipe`, `finish` and `limit` in collection mode. No votes or rankings are inferred. Pass each photo's `source` and `entries` to `render_sheet` for a side-by-side comparison, or pass one entry's `recipe` and its `source` directly to `render_image`. Give each render a new PNG output filename. Running a finished recipe through `develop_shoot` again would replace its print settings.
