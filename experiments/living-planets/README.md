# Living Planets preview

Run `node experiments/living-planets/build.mjs` in a checkout with the repository dependencies installed. Open `output/living-planets/index.html` in a browser with WebGL2. Keep the file there so it can load Babylon, the app's fonts and the local renderer resources. Rebuild to sample a newer HEAD.

The preview opens on the most populated site. Choose a file in the list or click a habitat to fly to it. **Inspect habitat** isolates the same assembly for an unobstructed orbit. Append `#habitat` to the preview URL to start there with a two-deck example when available. Drag or use the arrow keys on the canvas to orbit. Scroll or press plus and minus to zoom. **Site view** returns to the landing approach. **Planet** opens the globe.

Use **Replay growth** to rebuild the site from an empty basin. **Preview next deck** adds a temporary floor to a selected habitat until you undo it, change selection, or move in time. The preview never modifies a file it depicts.

## What the recording means

- The builder asks Git for up to 48 first-parent commits with additions or modifications in six folders under `src`. It keeps JavaScript and CSS paths, commit dates and short hashes. Merge changes are compared to the first parent. The preview skips commits with no matching files.
- A path gets a fixed plot when it first appears. Its habitat gains a deck at 1, 2, 4, 8 and subsequent powers of two recorded changes. Paths persist after removal or renaming. This measures activity during the sample period. Individual agent edits within a commit are indistinguishable.
- The six strongest routes at the selected step connect folders changed together. They do not imply code dependencies. The histogram covers all recorded commits. District playback skips unrelated changes.
- The communications hub, grounded Petrel, landing berth, arrays and dish are scenery shared across districts. Only the habitats count files. The viewer reads a local recording and has no connection to live agents or transcripts.

## Model coordinates

The airlock faces −Z, +Y points up, and the origin sits on the ground between the leveling feet. The 6.6-unit front sets the scale. The front elevation governs window spacing and deck height. The plan governs cooler placement and the stair centerline. Depth is a compromise between the plan and the two side elevations. The pressure shell, braced base, service joints and roof move as independent rigid parts. For example, adding a deck inserts a pipe chase above the existing roof seat and raises the roof by exactly one chase and one deck.

Everything in the scene is generated locally from code. The preview reuses the app's world materials, Breakwater fabrication tools, hub and berth, and the current Petrel source. It does not change the Electron app or add art to its asset pack.
