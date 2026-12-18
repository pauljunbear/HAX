# Personal film stocks

Pick the treatment that fits the photograph before you see its name. Develop your choice, save a version and try it across a different shoot. The editor and assistant use the same still recipes. The twelve starters are creative interpretations of film. They do not predict the exact response of a physical emulsion, scanner or printer.

See [development and personal preferences](development.md) for the Print controls, recipe explorer and optional My taste profile.

## Start a comparison

1. Open a photo or add a group to **Sheet**. Close the sheet and choose **Stocks** beside Print room. **Current** uses the active image. **Sheet** uses included photos from the sheet. Comparisons always develop the source directly so every candidate starts with the same pixels.
2. Select the checkmarks for two to 24 distinct recipes. The starting set has twelve. **Clear selection** lets you make a smaller set. Use **Blind comparison**. Browsing the library first shows stock names. For an unprompted comparison, launch the blind view directly.
3. Press **A** or **B** to choose a print, **T** for a tie or **S** to skip. Click either image to vote. **Detail** magnifies both prints together. Move over a print to inspect the same area. Use Previous to change an earlier response. Names stay hidden until you reveal or leave for the named library.
4. Close to pause. In the same browser on the same site, reopen the same set of photos in the same order with the same selected recipes. Local file selections themselves disappear on reload. A local study link reloads its ten copies automatically.
5. **Reveal → Reveal results** finishes the comparison early. After the last pair choose **Reveal results**. Inspect counts, review each pair or open a stock on a photo where you picked it. **Results** downloads the responses and recipes as JSON. **Start over** asks before replacing this ballot. A fixed roll keeps its paper order. Other comparisons shuffle again.

With twelve stocks and ten photos there are 60 pairs. Each stock appears once per photo, five times on each side over the full set. The first ten pairs cover all ten frames. An odd selection needs one extra appearance per photo. A small pool can exhaust opponents and then repeat pairings. In a partial comparison, stocks may have different numbers of chances. Read the picks alongside the losses and ties. Skips do not count for either side. A result is a record of your choices on these images. It does not automatically change your library.

## Make a stock yours

Open a stock. Change the base film, exposure, strength, grain or halation (light spreading around highlights). Check **Original**, then try the next photo with the same settings. Give your version a name and use **Save to My stocks**. A new version under that name keeps the previous settings. A new name makes a separate copy. **Apply to photo** replaces the current edit with the stock’s editable layers. Undo restores the previous edit. **Recipe** downloads one reusable JSON file.

To start from your own editor stack, add a Film layer, mix in other layers and choose **Stocks → Save current edit**. For the stock to travel between photos, keep a visible Film layer with positive strength, opacity and mix. Shapes fitted to subjects, brush strokes and time-based settings stay in **My looks**. A gradient, color range or brightness range can travel with a stock.

**Stocks → Manage in My looks** opens version history, renaming, deletion, backup and restore. The stock shelf reads the latest eligible recipes here. Saving an ineligible version keeps the history in My looks. Use **Back up all** before clearing browser storage or switching sites. A library backup has settings only. It does not include the photos or comparison responses.

## Private proof setup

Start the [local study server](../README.md#make-a-private-gallery) with the optional folder of ten numbered JPEGs. Open [the blind comparison](http://127.0.0.1:4317/?sheet=study&lab=blind&roll=1824) or [the named library](http://127.0.0.1:4317/?sheet=study&lab=stocks&roll=1824). A fixed roll number assumes the same input order, stock recipes and scheduling code. The URL carries no photos or votes. The browser remembers progress by a fingerprint of the actual inputs, recipes and roll. This hides names in the interface. Anyone inspecting the code or downloaded results can discover them.

For a paper check, print a single sheet first at actual size. Disable automatic image adjustments if available. Keep the same paper, light and printer settings for both sides. Record the round and side before looking at the answer key. Compare shadow detail and grain against the screen after the ink dries.

See the [verification steps](../.agents/skills/verify-imhax/features/film-stocks.md) and [local assistant](../mcp/README.md#work-with-film-stocks).
