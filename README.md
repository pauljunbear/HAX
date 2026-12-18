# imHAX Studio

Open a photograph, try combinations on the actual image, and keep the parts you like. Studio runs in the browser. The optional local assistant can repeat the same edits from a recipe.

- [Develop a still, compare versions and remember your picks](docs/development.md)
- [Develop a personal film stock and compare photos blind](docs/film-stocks.md)
- [Compare still prints, combine effects and select by light or depth](docs/print-room.md)
- [Animate effects, fit subjects across a shoot and export at full size](docs/motion-studio.md)
- [Fit a look to each photo, select subjects and time several masks](docs/film-studio.md)
- [Paint an effect onto part of a photo](docs/brush-masks.md)
- [Select a color, protect edges and animate a mask](docs/selection-motion.md)
- [Explore textures and animate a print](docs/texture-lab.md)
- [Save a look and edit a shoot](docs/shoot.md)
- [Audit and measurements](docs/studio-audit.md)
- [Implementation and release plan](docs/studio-plan.md)
- [Every filter, setting, stock and mix](docs/filter-catalog.md)
- [Local assistant setup and tools](mcp/README.md)
- [Verification map](.agents/skills/verify-imhax/features/README.md)

## Try an effect

Open `/` to work on a single photo. The sample starts with dithering. Opening your own picture starts with the original.

- Choose a print below the photo to replace the selected effect. Swipe the prints or use the arrow keys to explore. Open the grid to search by effect or variant, such as Atkinson.
- Drag across the photo to adjust layer strength. Hold still for the original. Click the name of the adjustment to change a different setting. Click the number to reset just that setting.
- Use **+** to preview a new effect on top of the current edit. **Layers** lets you switch, reorder, hide, remove and mask effects.
- Choose **More options → Full studio** for all controls. **Simple** returns to the photo with the same layers and undo history. The direct link `/studio` opens Full studio.
- **Export** offers the full-size photo or the editable recipe. Keep the original photo with the recipe to reopen the edit.

## Try a print in a minute

1. Start Full studio at `/studio`. Use the sample or drop a JPEG, PNG or WebP on the editor. `/classic` retains the earlier editor.
2. Open **Print room**. Choose **Violet wash** for a portrait, **Petrol blue** for street reflections or **Citron** for architecture.
3. Adjust the two controls. Choose **Pin print** to hold a version, then compare it against a second print. Try a finishing effect at low opacity.
4. **Apply print** keeps each layer editable. Use the brush on any layer to select a brightness range, drag a gradient or paint the effect by hand.
5. Hold **Space** for the original, drag **Split**, or click **Inspect** and move the point with the arrow keys. Undo and redo with Cmd/Ctrl-Z and Shift-Cmd/Ctrl-Z. A completed slider drag is one edit.
6. **Export → PNG** preserves the dimensions of your open photo. JPEG uses 95% quality. **Editable recipe** saves settings as JSON. To resume, open the photo, then open the JSON. Download your work before leaving. History and the bookmark belong to this session.

## Paint a layer

Choose the brush beside a layer. Paint to reveal the effect or begin with Erase to brush it away. Use Overlay to check the edges. Apply the mask, open a second layer’s brush and choose **Copy mask from…** to reuse the painted shape. Saved looks and printed frames retain their masks.

## Move a selection

Open **Color** in the brush and sample the photo before the effect. Adjust Tolerance, then paint with **Protect edges**. Use **Animate mask** and drag the photo to place the end of the move. Apply saves the current frame and the path. Download exports an interactive player, a GIF or 21 editable frames for Origami.

## Keep the colors and move the ink

Open **Texture lab** above the layers. The first of six prints is suggested from your photo’s light and detail. Select a crop to see it full size. Try **Shuffle** for another set of settings. **Keep color** preserves hue while the ink changes brightness. Turn it off to try each print’s ink and paper colors. Use **Before** to compare.

Drag across the photo to move the ink, use the arrow keys on the slider or press Play. Choose **Interactive HTML** for an offline piece, **Loop GIF** for a silent loop, or **Origami kit** for an image sheet, editable frame settings and a JavaScript patch. Each download includes rendered images. Motion has 21 positions and a maximum long edge of 720 pixels.

**Apply texture** keeps the visible frame as one editable Press Screen layer. Save the look or export the photo at full size. Reopening the lab updates a visible, unlocked final Press Screen with normal blending and all tones. Lock it to build a second print layer on top.

## Carry a look through a shoot

Choose **Save** beside the look name or press Command/Ctrl-S. Give it a name. **My looks** previews your saved edits on the current image. Select one to apply it, then use Undo to step back. **Manage looks** lets you rename a look, save a new version, revisit earlier versions, delete a look or back up the collection. A backup restores into the current collection. Duplicate entries are skipped and conflicting names get a numbered suffix. Download a backup before clearing site data, switching browsers or leaving a private window. Settings live in the current browser and site. Photos never enter the backup.

Use **Sheet** or drop several photos onto Studio. The sheet holds up to 30 local photos until reload. Pick a look, compare originals, then click any frame to inspect it or use its photo to edit the shared layers in Studio. Arrow keys move between readable frames. Escape returns to the grid. The shared look and mix also change in the editor. Each frame can have its own mix. The reset arrow makes that frame follow the shared mix again.

Uncheck any photos to leave them out. Choose **Contact sheet** to save one JPEG, or **PNG + JSON** or **JPEG + JSON** to download a ZIP of selected photos and their editable settings. Numbers pair each output with its settings. The small previews favor speed. For the contact print, imHAX renders each selected edit at source size before fitting it onto the page. Cancel stops the export without downloading a partial archive.

## What changes when you click

**Looks** and **Mixes** replace the stack. **Effects**, **Film** and **Pairings** append a layer. Some effects start with a visible example setting. A reset arrow restores that control’s underlying default. **Mix** blends the entire result with the original. Try **Shadow ink** to see a change limited to darker tones.

Quick previews fit a 1,440-pixel longest edge. For larger photos up to 8 megapixels and 8,192 pixels per side, choose **Full res** under the preview to check the actual export pixels. Turn it off to speed up editing. The toggle leaves history alone. The final image reruns the recipe on the open image at source dimensions. Fixed-pixel grain, dots, offsets and sharpening can look different at that size. A local photo study opens its prepared copy. To render the camera file, open it and apply the downloaded recipe. A 48 megapixel input guard is an upper limit. Available memory and canvas limits vary by device.

## Run locally

Use Node 22.13 or newer and npm. The local assistant has its own lockfile. The browser editor does not need an API key or a remote database.

```sh
npm ci
npm ci --prefix mcp
npm run dev
```

Open [Studio](http://localhost:3000/). For a production build, stop development in this checkout, run `npm run build`, then `npm start`. Development and production share `.next`.

### Make a private gallery

Bun and a local photo are needed for this optional step. Pick a new directory outside the checkout. The output contains photos and rendered variants. Anyone with the folder can view them.

```sh
npm run atlas -- "$HOME/Pictures/source.jpg" "$HOME/Pictures/imhax-studies"
npm run build
npm run review -- "$HOME/Pictures/imhax-studies"
```

Open [the gallery](http://127.0.0.1:4317/examples/). Click a step of a look to open just that stage in Studio. The review process binds to loopback. Keep the folder out of the app's public directory. Stop the process with Ctrl-C.

To enable a private demonstration, pass a second directory containing ten JPEG copies named `01.jpg` through `10.jpg` after the gallery directory. The review server accepts only those names under `/examples/shoot/`. Open [the ten-photo sheet](http://127.0.0.1:4317/?example=mix-signal-red&sheet=study). Keep both directories outside the repository.

### Connect Origami Studio

The ZIP contains Start.png, End.png, two editable JSON files, imHAX.js and wiring instructions. Put End over Start. Add the JavaScript patch, feed Time into it, then connect its Opacity output to End. Turn Play off to drive Progress with a gesture. The bridge animates two rendered stills. Change the actual filter settings back in imHAX. Transparency is flattened on black in this kit.

### Verify

```sh
npm run lint
npm run type-check
npm run verify:worker
npm run test:ci
npm run test:mcp
npm run build
```

Run `npm run test:e2e` against the instance in the [feature recipe](.agents/skills/verify-imhax/features/studio.md). `npm run catalog` refreshes the filter reference after registry changes. If the Classic worker changes, rebuild its served copy with `node scripts/sync-effects-worker.mjs --write`. Keep generated photos and personal recipes outside Git.

## License history

The previous README specified MIT and the project manifest specifies ISC. No license choice has been changed in this revision. Resolve the discrepancy before redistributing.
