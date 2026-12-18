# imHAX Studio

Open a photograph, try combinations on the actual image, and keep the parts you like. Studio runs in the browser. The optional local assistant can repeat the same edits from a recipe.

- [Audit and measurements](docs/studio-audit.md)
- [Implementation and release plan](docs/studio-plan.md)
- [Every filter, setting, stock and mix](docs/filter-catalog.md)
- [Local assistant setup and tools](mcp/README.md)
- [Verification map](.agents/skills/verify-imhax/features/README.md)

## Try a print in a minute

1. Start Studio at `/` or `/studio`. Use the sample or drop a JPEG, PNG or WebP on the editor. `/classic` retains the earlier editor.
2. Choose **Mixes → Signal red**. Clarity brings out edges, Cutout flattens small details, Gradient Map replaces grays with color and Pattern adds the last dots. Each step remains editable.
3. Open **Gradient Map** and lock it. Pick a mood and choose **Remix**. The colors stay in the recipe even if another layer changes how they look. Move the layer, lower its opacity or apply a blend only to the shadows. Pinning protects against remixing. Choosing a whole look replaces the recipe.
4. Hold **Space** for the original, drag **Split**, or click **Inspect** and move the point with the arrow keys to see what each layer did. Undo and redo with Cmd/Ctrl-Z and Shift-Cmd/Ctrl-Z. A completed slider drag is one edit.
5. Bookmark the version. Try **Night bus**, then use **Swap** to compare. In **Loop**, choose your saved version as the start, set the duration and scrub through. Save a GIF or an Origami kit.
6. **Export → PNG** preserves the dimensions of your open photo. JPEG uses 95% quality. **Editable recipe** saves settings as JSON. To resume, open the photo, then open the JSON. Download your work before leaving. History and the bookmark belong to this session.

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
