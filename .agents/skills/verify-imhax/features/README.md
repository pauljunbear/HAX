# Verification map

| Surface                                   | Entry                                                   | Drive                                                  |
| ----------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------ |
| Studio, Classic and optional studies      | `/`, `/studio`, `/classic`, `/examples/` in review mode | [Edit and compare](studio.md)                          |
| Film stocks and blind choices             | Studio → Stocks, private sheet                          | [Develop, vote and reopen](film-stocks.md)             |
| Still prints and spatial masks            | Print room, layer brush and assistant                   | [Compare and reopen prints](print-room.md)             |
| My looks and contact sheet                | Studio and optional local photo set                     | [Save, compare and export](shoot.md)                   |
| Brush masks                               | Studio → layer brush                                    | [Paint, copy and verify a selection](masks.md)         |
| Color selection and mask motion           | Studio → layer brush → Color or Animate mask            | [Check selection and motion](selections.md)            |
| Per-photo edits, subjects and timeline    | Studio → Sheet, Subject and Timeline                    | [Verify the shoot and rendered pixels](film-studio.md) |
| Batch fitting, keys and full-size exports | Studio → Sheet, Timeline and Export                     | [Verify Motion Studio](motion-studio.md)               |
| Texture lab                               | Layers → Texture lab                                    | [Compare prints and animate](texture.md)               |
| Assistant and Origami                     | Local standard input and output, Studio Loop            | [Render, trace and carry an edit](tools.md)            |

For each run keep a new evidence directory outside the checkout. Capture `git rev-parse HEAD`, `git status --short`, `.next/BUILD_ID` for production, versions and hashes of any changed test or external checker and source fixture. Keep test downloads unique. Cypress uses a per-run directory. Use the same app build for health, interaction and export.
