# Living Planets in Agent Orrery

Run `node experiments/living-planets/launch.mjs` in a checkout with the app's dependencies installed. This starts the regular Electron app with its own temporary profile. Search for **migrations** with Ctrl+K (Cmd+K on macOS), open the folder under **orion-api**, then choose **Visit settlement** on the planet card.

The example writes sample files and matching Claude edit records only in that temporary profile. A first group arrives after six seconds, then another edit every three seconds for about six minutes. The normal tracker processes them and the app stays open after the stream ends. Quit that copy of Agent Orrery to remove the profile.

For a project of your own, run `npm start` and open a folder planet in Live. If another copy is using your normal profile, quit it first. A planet starts with a landing site. Each distinct file in its retained Ship’s Log gets a building. New edits add decks when the count reaches 2, 4, 8 and subsequent powers of two. The view shows up to 84 paths per planet. Older edits outside the log can contribute to the planet's total without producing buildings.

Click a building or pick its file and choose **Watch construction**. Drag to orbit, scroll to zoom, pause, scrub or switch to **2×**. Construction is an illustration of each recorded building. Changes that arrive during a replay appear in the overview when you return. Press Escape to go back to the settlement, then again to return to orbit. History, procedural stand-ins and projects where the log hides file names have no settlement control.

## Separate Git preview

Run `node experiments/living-planets/build.mjs` in a checkout with the repository dependencies installed. Open `output/living-planets/index.html` in a browser with WebGL2. Keep the file there so it can load Babylon, the app's fonts and the local renderer resources. Rebuild to sample a newer HEAD.

The preview opens on a colony with all six districts. **Replay growth** starts with an empty basin. Each commit brings in new buildings or adds decks to existing ones. The lower-left readout counts each kind of change. Use the timeline to step through commits or scrub in either direction.

Choose **Watch a build** to see a lunar worksite. The time-lapse shows the footings, steel frame, cladding, roof and power-up. A crane lifts one two-window section from the rack for each deck. Other components go in between lifts. Pause, drag the segmented slider, orbit, or switch to **2×**. **Exit build** returns to the finished model and restores the Git timeline at the same commit. Choose **Files** to inspect another building or **Colony** to zoom out. **Inspect building** opens the finished model. **Preview next deck** fits an extra deck until you undo it, select another building, or move in time. The preview never modifies a file it depicts.

**Colony** returns to the wide view. **Landing view** frames the flight line. The globe button opens the planet. Drag or use the arrow keys on the canvas to orbit. Scroll or press plus and minus to zoom. Append `#construction` to the preview URL to start with an assembly or `#habitat` to inspect a finished habitat.

## What the recording means

- The builder asks Git for up to 48 first-parent commits with additions or modifications in six folders under `src`. It keeps JavaScript and CSS paths, commit dates and short hashes. Merge changes are compared to the first parent. The preview skips commits with no matching files.
- The full recording assigns each path a fixed plot. Its building gains a deck at 1, 2, 4, 8 and subsequent powers of two recorded changes. Paths persist after removal or renaming. This measures activity during the sample period. Individual agent edits within a commit are indistinguishable.
- The six strongest routes at the selected step connect folders changed together. They do not imply code dependencies. The histogram covers all recorded commits. District playback skips unrelated changes.
- The communications hub, grounded Petrel, landing berth, arrays and dish are scenery shared across districts. Each file gets one of four designs by position in its district. The habitat, observatory, greenhouse and fuel works are visual variations. They do not classify the file's purpose. Construction stages illustrate how the parts fit together. The recording supplies no construction times. The viewer reads a local recording and has no connection to live agents or transcripts.

## Model coordinates

The airlock faces −Z, +Y points up, and the origin sits on the ground between the leveling feet. The 6.6-unit front sets the scale. The front elevation governs window spacing and deck height. The plan governs cooler placement and the stair centerline. Depth is a compromise between the plan and the two side elevations. The four designs share the pressure shell and equipment mounts. The pressure frame is recessed behind the wall panels. The hoist follows a vertical pickup, a traverse above the frame and a vertical set-down. A preview deck starts at the existing roof seat, adds a utility chase and shifts the roof up one storey and one chase. The crane, supplies and internal beams are illustrative. The colony replay uses a simplified steel frame in place of the detailed worksite.

Everything in the scene is generated locally from code. The preview reuses the app's world materials, Breakwater fabrication tools, hub and berth, and the current Petrel source. It does not change the Electron app or add art to its asset pack.
