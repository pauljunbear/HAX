# A look across a shoot

[PAU-470](https://linear.app/pauljun/issue/PAU-470/imhax-studio-save-a-look-and-edit-a-shoot-on-a-contact-sheet) builds on the local Studio. An edit used to last until the tab closed unless the photographer exported JSON. Trying that edit on a shoot meant opening one frame at a time.

## Product requirements

1. **Keep an edit.** Save the entire recipe under a name, including mix, lock, mask and blend. Reopen Studio with a different image and see personal looks on that image. Recalling a look is one undoable edit. Keep previous versions and allow rename, confirmed removal, backup and restore. Storage errors must leave the editor and portable recipe export available.
2. **Judge a series.** Open a contact sheet from the editor, multi-select or drop local files, and compare one look across ten different photographs. Switch looks without reselecting files, see originals, inspect a frame at editing size, change individual strengths and exclude frames. Return to the same editor with the sheet available until reload.
3. **Take it home.** Download a shareable proof sheet or original-size PNGs or JPEGs with editable recipes. Keep names unique. Never modify originals. Show progress and allow cancellation. Make unreadable files removable without losing successful frames.
4. **Curate by subject.** Compare five treatments on real photographs with a blind reveal. Use observed differences to guide the first choices. Keep specialist options available. Machine checks cannot determine artistic preference.

## Implementation and evidence

A saved look owns a name and a newest-first sequence of validated v1 recipes. Only settings go into this browser's storage. The editor owns the current recipe and its undo history. A contact sheet holds session-only file references, selection and optional mix overrides. All frames inherit the shared recipe until export, when the selected recipes become a snapshot. The sheet uses a single preview queue and bounded rasters. The renderer processes full-size outputs one at a time.

Prove storage round trips and invalid input first. Check reopen, undo, backup, bad image recovery, name collisions, canceled exports, source dimensions, per-frame settings, decoded pixels, desktop and narrow layouts in a browser. Preserve Classic, Loop, the existing local photo gallery and MCP recipe compatibility. No account, cloud sync, source upload, change to v1 pixel semantics or public release in this milestone.

## What the pictures showed

In the ten-photo study, Portra Soft kept detail around the eye in frame 02 and lettering on the bus in 06. Signal red gave the crossing and building strong silhouettes. Blue hour deepened an already dark face in 04. Shadow ink brought a blue cast to the same shadows. Sun print gave the light leak in 10 a graphic edge and turned the brightest skin tones in 02 orange. These are starting points for a photographer to judge. Studio keeps all existing looks available.

## Limits

The sheet holds 30 files to bound thumbnail memory. At most one sheet preview runs at once. Selection and per-frame overrides last until reload. My looks stores at most 4 MB of recipe data, subject to available browser storage. Browsers with Web Locks serialize simultaneous saves to the same origin. Other browsers perform a conflict check which cannot guarantee simultaneous writes. A single exported JSON remains a version 1 recipe that works in the editor and local MCP. A full collection backup must be restored through My looks.

The [verification map](../.agents/skills/verify-imhax/features/shoot.md) describes local proof and untested surfaces.
