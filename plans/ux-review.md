# Web UI UX review (`apps/web`)

## Goal

Make LoupeCam's web UI (`apps/web`, shared by the browser client and Tauri desktop app) immediately clear, accessible, and reliable for outside users who have never seen the app before—across desktop and phone viewports, keyboard and screen-reader navigation, and disconnected/error/busy/no-camera states—while staying strictly within existing screens and product scope.

## Environment & constraints

- Scope: `apps/web` only (live view, controls, capture and gallery, recording, calibration wizard, access/first-run setup, updates, casting, `/target`, `/cast`, and disconnected / no-camera / error / busy states). The native Pi kiosk (`crates/loupecam-kiosk`) is out of scope.
- Do not add new pages or new product features; capture those as open questions / suggestions below.
- House rules:
  - No native `<select>` for small sets: inline chips or segmented controls.
  - Custom accessible controls (`react-aria-components`), no native form inputs (`<select>`, `<input type="range|checkbox|radio">`, `<progress>`).
  - No `title=` tooltips, and no `alert`/`confirm`/`prompt`; confirm destructive actions inline.
  - Style SI prefixes together with their unit (non-breaking, unified unit styling).
  - Use the Oxford comma consistently.
  - Local time visible, UTC one tap away.
- PRs #1, #2, and #3 are merged into `origin/master` and into this branch.

## Ranked findings

### P0 — Functional & legibility bugs

1. **Slider numeric fields corrupt values for every scaled unit (`widgets.tsx`, `Controls.tsx`, `Record.tsx`).**
   - `NumberField` formats values with display units (`7.69 ms`, `18%`, `8.0 Mb/s`, `1.5 min`), then commits `parseFloat(text)` directly into raw base units (`µs`, `0..1`, `kbps`, `s`). Focusing and blurring `Target (18%)` jumps it to `60%`; typing `10` into `Time (7.69 ms)` sets `50 µs`.
   - **Fix:** Replace with unit-aware custom numeric editing (or React Aria `NumberField` / unit-aware parser) that interprets typed numbers in the displayed unit (and understands `µs`/`ms`/`s`, `%`, `kb/s`/`Mb/s`, `s`/`min`).

2. **Global `Space`/`Enter` shortcut breaks keyboard activation of all controls; advertised `F`/`1` shortcuts do not exist (`App.tsx`, `Viewer.tsx`).**
   - `App.tsx`'s `window` keydown listener only skips `input, select, textarea`. Pressing `Space` or `Enter` on any focused `<button>`, link, toggle, or section header calls `e.preventDefault()` and triggers `capture()` instead of activating the control.
   - `Viewer.tsx` buttons advertise `Fit (F)` and `Actual pixels (1)`, but neither `F` nor `1` is implemented.
   - **Fix:** Ignore global shortcuts when focus is inside any interactive element (`button, a, input, select, textarea, [role="button"], [role="switch"], [role="slider"], [role="radio"], [role="option"], [contenteditable]`) or when modifier keys are pressed; bind `Space` (not `Enter`) for capture only when focus is outside controls; implement `F` (fit) and `1` (1:1) zoom shortcuts in `Viewer`.

3. **Busy overlay on the live canvas is nearly illegible, and the topbar dot turns red while capturing (`Viewer.tsx`, `App.tsx`, `index.css`).**
   - `.viewer-message` renders muted grey text (`#8b939c`) with no backdrop directly over the live image—`"capturing at full resolution"` almost disappears against the specimen grid.
   - `.dot` only has `.ok` (streaming) vs red (everything else), so busy capture and searching look identical to an error/disconnect.
   - **Fix:** Put `.viewer-message` inside a high-contrast dark frosted card/pill with a subtle activity indicator when busy/connecting/searching. Replace the bare unlabeled dot in `.topbar` with an accessible status badge distinguishing `Live` (green), `Busy` / `Searching` (amber), and `Offline` (red).

4. **No-camera state displays `78400%` zoom and `0 × 0` resolution (`Viewer.tsx`, `Controls.tsx`).**
   - When `frame` is `null`, `fw = 1` produces `fitZoom = 784` (`78400%`). When `device` is `null`, `resolutions` falls back to `[[0, 0]]`.
   - **Fix:** Hide the zoom bar when no frame is loaded; show actionable empty-state guidance (`Connect a supported USB camera…`) on the stage; disable camera controls when no device is present and show `No camera` instead of `0 × 0`.

5. **Read-only Viewer role (`role === 'view'`) sees mutating controls enabled (`App.tsx`, `Controls.tsx`, `Record.tsx`).**
   - The UI checks `isAdmin` but never `canOperate` (`role === 'operate' || role === 'admin'`). Viewers can click Capture, Record, ROI, white balance, and sliders, getting 403 errors.
   - **Fix:** Gate operator actions on `canOperate`, disable mutating controls for `view` role, and display a clear `View-only` indicator.

6. **Broken inline formatting and mismatched directional copy (`Access.tsx`, `Calibration.tsx`, `index.css`).**
   - `SetupWizard` renders literal backticks around `` `journalctl -u loupecam` `` instead of `<code>`.
   - `CalibrationPanel` step 4 reads `None (use objective × adapter below)` even though the `Scale` section is *above* `Calibration`.
   - Links outside `.gallery` and `.update-banner` (such as Calibration's `Open the target page`) have no dark-theme styling and render in low-contrast default browser blue (`#00e`).

### P1 — House rules & accessibility

7. **Native form controls and `<select>` dropdowns throughout (`widgets.tsx`, `Controls.tsx`, `Record.tsx`, `Updates.tsx`, `Calibration.tsx`, `Access.tsx`, `Cast.tsx`).**
   - 13 `<select>` menus exist, all with small sets of 3–5 options (Anti-flicker, Resolution, Readout speed, Curve, Preview max width, Preview demosaic, Capture save to, Capture demosaic, Recording max size, Recording stream, Update interval, Calibration line spacing, API key role).
   - Native `<input type="range">`, `<input type="checkbox">`, `<input type="radio">`, `<progress>`, and hidden `<input type="file">` are used across all panels.
   - **Fix:** Introduce `react-aria-components` and build custom accessible primitives in `widgets.tsx`: `Section` (`Disclosure` + `DisclosurePanel`), `Slider` (React Aria `Slider`), `Toggle` (React Aria `Switch`), `Segmented` and `Chips` (`ToggleButtonGroup` / `ToggleButton`), `RadioCards` / `RadioList` (`RadioGroup` + `Radio`), `TextInput` (`TextField` + `Input`), `ProgressBar`, `FileTrigger`, and `ConfirmButton` (`Button`). Convert all small-set `<select>` controls into segmented controls or wrapping inline chips. Add clear `:focus-visible` / `[data-focus-visible]` keyboard focus rings.

8. **16 collapsible `<Section>` headers are non-interactive `<header onClick>` elements (`widgets.tsx`).**
   - Unreachable via Tab, invisible to screen readers as disclosures, and missing `aria-expanded` / `aria-controls`.
   - **Fix:** Replace with React Aria `Disclosure` + `<Button slot="trigger">` + `DisclosurePanel`.

9. **20+ `title=` tooltips across the app & unconfirmed destructive calibration actions.**
   - Every toolbar button, slider hint, gallery action, histogram clipping indicator, and cast button relies on `title=`, which violates house rules and fails on touch/keyboard devices.
   - `CalibrationPanel`'s `Forget` buttons delete dark/gain/flat-field/scale/color calibrations immediately on a single click.
   - **Fix:** Remove every non-`<iframe>` `title=` attribute. Surface essential info inline (e.g., clipping readout beside the histogram, active drawing-tool instruction bar with `Cancel` button on the viewer, concise inline hints where needed, `aria-label` on icon buttons). Wrap calibration `Forget` buttons in `ConfirmButton`.

10. **SI prefix styling, Oxford commas, spelling consistency, and local + one-tap UTC timestamps (`format.ts`, `Gallery.tsx`, `Calibration.tsx`, `Updates.tsx`, `Access.tsx`, `Controls.tsx`, `Record.tsx`, `Cast.tsx`).**
    - **SI prefixes & units:** Keep SI prefixes and their unit styled together inside a non-breaking `<span className="unit">` (`µs`, `ms`, `s`, `µm`, `mm`, `Hz`, `kB`, `MB`, `GB`, `Mb/s`), separated from the numeric value by a non-breaking space so units never wrap across lines (`7.69` / `ms` on phone). Fix `1.2 %` to `1.2%`.
    - **Oxford commas & spelling:** Fix missing Oxford commas (`watch, use, and configure`; `access, updates, and calibration`; `vignetting, dust shadows, and color shading`; `in view, in focus, and lit`; `Image, SVG, PDF, or HTML`). Unify `Color` vs `Colour` spelling to `Color` (matching `Controls.tsx` and API types).
    - **Local time + UTC one tap away:** Build a `<Timestamp>` component showing local time by default and switching to/revealing UTC on one tap/click (`aria-pressed`), and use it in Gallery (displaying `CaptureEntry.modified`, currently hidden), Calibration (`measuredAt`), Updates (`lastCheck`, `publishedAt`), Access (`lastUsed`), and Recording (`last.started`).

### P2 — Layout, visual hierarchy & narrow (phone) experience

11. **Phone layout (390 px) breaks the topbar and crushes the control sidebar (`index.css`, `App.tsx`).**
    - `.topbar` wraps stats mid-unit (`7.69` / `ms`) and squishes `.dot` into an oval (missing `flex-shrink: 0`).
    - `.sidebar` is capped at `max-height: 45vh` while `.viewer` expands to 546 px with large black letterbox margins, leaving ~160 px for scrolling all controls.
    - Toolbar buttons are ~24 px tall (`padding: 3px 9px`), cramped for touch.
    - **Fix:** Give `.topbar` clean responsive wrapping and hide secondary telemetry or move it cleanly without squishing the status pill; size `.stage` proportionally on narrow viewports (`height: clamp(220px, 42vh, 360px)`) so `.sidebar` gets comfortable scrolling room; increase interactive target heights (`min-height: 30px` desktop, `36px` touch/narrow).

12. **Sidebar visual hierarchy and initial scroll length (`App.tsx`, `Controls.tsx`).**
    - 7 sections are open by default, burying `Captures` past 12 sections and making every panel look identical.
    - Collapsed sections give no indication of their current state.
    - **Fix:** Collapse secondary image-processing sections (`Color`, `Tone`) by default while keeping `Exposure`, `Sensor`, `White balance`, `Capture`, and `Captures` open. Add concise muted summary tags in section headers (e.g., `Auto`, `Daylight`, capture count, active calibrations, recording preset) so users can scan settings at a glance.

13. **Toolbar grouping, active-tool feedback, and video-encoder gating (`App.tsx`, `Viewer.tsx`, `Record.tsx`).**
    - Tools, overlays, and capture/record actions sit in one undifferentiated strip.
    - Selecting `Draw ROI`, `White-balance region`, or `Chart box` shows no persistent prompt or mobile-friendly cancel button on the canvas.
    - When `status.encoders.length === 0` and mode is `video`, `Record` remains enabled and immediately fails on click.
    - **Fix:** Group toolbar items visually (tools, overlays, primary actions) with subtle separators; render a clear floating mode banner over the viewer when a region-drawing tool is active (with a `Cancel` button); disable `Record` when in video mode with no H.264 encoder (while keeping Timelapse stills recordable) and explain why inline.

14. **Error vs info toasts lack visual distinction and ARIA live regions (`App.tsx`, `index.css`).**
    - Error messages look identical to save confirmations and disappear after 4 s with no dismiss button.
    - **Fix:** Support `info`, `ok`, and `error` toast tones with appropriate `role="status"` / `role="alert"`, longer dwell for errors (7 s), and a manual dismiss button.

### P3 — Screen-specific clarity & polish

15. **Gallery item clarity (`Gallery.tsx`).**
    - Display each capture's local timestamp (UTC one tap away), media/location badges (`Video`, `RAW`, `USB`), formatted size, and clearly labeled Download / Delete actions without cryptic raw glyphs alone.

16. **Setup wizard, Login, and Disconnected screens (`Access.tsx`, `App.tsx`).**
    - Place auth/setup flows in a clean surfaced card with explicit accessible labels, stacked mobile password fields, bottom breathing room, primary submit buttons, and clearer server-unreachable troubleshooting + retry feedback.

17. **Histogram readout (`Histogram.tsx`).**
    - Add a compact label bar above the histogram canvas showing `Brightness` and an inline clipping warning badge (`X.X% clipped`) instead of a hidden `title=`, plus `role="img"` and descriptive `aria-label`.

18. **`/target` and `/cast` polish (`Target.tsx`, `Cast.tsx`).**
    - `/target`: Apply `cursor: none` only while showing an active calibration pattern (`pattern.kind !== 'idle'`); add Full screen / Exit full screen toggle; display physical screen dimensions cleanly so they are easy to enter in Calibration → Scale.
    - `/cast`: Show empty-state instructions explaining how to cast from LoupeCam's `Cast to display` panel, and only show the `Return to camera` button when content is actively cast. In `CastPanel`, state accepted file types inline (`Image, SVG, PDF, or HTML`).

19. **Updates copy when `u.enabled === false` (`Updates.tsx`).**
    - Current text assumes the desktop app even when running CLI `loupecam serve --no-update-check`. Clarify that self-updates are turned off on this server and mention `File → Check for Updates` for desktop app users.

## Decisions

- **Control library:** Add `react-aria-components` (`^1.23.0`, React 19 compatible) to `apps/web/package.json` for accessible custom controls (`Disclosure`, `Slider`, `Switch`, `ToggleButtonGroup`, `RadioGroup`, `TextField`, `NumberField`, `ProgressBar`, `FileTrigger`, `Button`).
- **Spelling:** Standardize user-facing copy on US English (`Color`) to match existing `Controls.tsx` (`Color`, `Color correction matrix`), `types.ts`, and `README.md`.
- **PR #3 behaviour (merged from `origin/master` `eb40e0c` in `172334e`):** `DeviceSummary.hardwareRoi` is always sent, so it is a required field with no fallback for its absence (`device?.hardwareRoi ?? false` only covers having no device). Without hardware ROI, the ROI tool is disabled, `R` does nothing, and an active ROI tool falls back to pan. Bit depths above `maxBitDepth` are hidden, and the capture toggle reads `Full resolution`.
- **Timestamp interaction:** `<Timestamp>` shows local date/time by default and toggles to UTC (`YYYY-MM-DD HH:MM:SS UTC`) on a single tap/click, keeping layouts compact without overlapping popovers in narrow sidebars.

## Findings from the merge check

- The simulated camera is an MU1803-HS (12-bit, ROI). The 8-bit, no-ROI case was checked by rewriting the `/api/ws` state messages in headless Chromium (Playwright `route_web_socket`).
- Single-select `ToggleButtonGroup` buttons are `role="radio"` with `aria-checked`, not `aria-pressed`. Test scripts must read `aria-checked`.
- The pan fallback is derived, as on master: the ROI choice is remembered, so ROI becomes active again if an ROI-capable camera reconnects before another tool is picked.

## Open questions & suggested future features (not built here)

1. **Gallery thumbnails and in-app lightbox preview:** Right now captures open raw files in a new browser tab. Adding thumbnail previews and an in-app viewer modal (with previous/next navigation and metadata) would make reviewing captures much faster, especially in the Tauri desktop app and on phones. *Recommendation:* Add a lightweight `?thumb=1` server endpoint (or lazy client preview for PNG/JPEG) plus a modal lightbox in a follow-up PR.
2. **Mobile tabbed or bottom-sheet control drawer:** Our responsive fix balances viewer and sidebar heights on phones, but serious mobile use would benefit from switching between a larger live view and a tabbed bottom drawer (`Live` / `Controls` / `Captures`). *Recommendation:* Consider if phone usage grows beyond quick viewing and snapping.
3. **One-click reset for image adjustments (Color / Tone / Exposure):** Users experimenting with saturation, contrast, black/white points, or black level currently have to drag each slider back manually. *Recommendation:* Add per-section `Reset` buttons once desired default values are confirmed.
4. **Distinguishing desktop updater vs `--no-update-check` in `/api/update`:** Today both send `enabled: false`, so the web UI cannot tell whether it is inside the Tauri desktop app or a CLI server started with `--no-update-check`. *Recommendation:* Expose a `managedBy` / `disabledReason` enum in `UpdateStatus` if the desktop and CLI update messages should diverge cleanly.
5. **Keyboard shortcuts reference dialog:** A small `?` button in the topbar opening a shortcuts & gestures sheet (`Space`, `Esc`, `R`, `W`, `F`, `1`, scroll/pinch zoom, double-click fit) would improve discoverability without cluttering the toolbar.

## Checklist

- [x] Capture before screenshots (desktop, phone, setup, login, `/target`, `/cast`, busy, no-camera/update/USB-blocked)
- [x] Write ranked UX review plan (`plans/ux-review.md`)
- [x] Commit 1: Add `react-aria-components`, build accessible custom widgets, SI unit formatter, and one-tap UTC `<Timestamp>`
- [x] Commit 2: Upgrade live stage, topbar, toolbar, viewer overlays, zoom/shortcuts, and Viewer-role gating
- [x] Commit 3: Convert Controls, Capture settings, and Recording to custom accessible chips/segmented/sliders and fix encoder/no-camera states
- [x] Commit 4: Improve Gallery, Calibration wizard, Updates, Casting, `/target`, Access/Setup/Login, and disconnected states
- [x] Commit 5: Responsive phone/desktop layout, visual hierarchy, and focus/contrast polish
- [x] Sync with latest `origin/master` (preserving PR #3 capability-dependent controls)
- [x] Verify `bunx tsc -b`, `bun run lint`, `bun run build`, and capture after screenshots (desktop & phone)
- [x] Merge PR #3 from `origin/master` (`172334e`), rerun typecheck, lint, and build, and check live view and controls headlessly for both the 12-bit ROI and 8-bit no-ROI cameras
