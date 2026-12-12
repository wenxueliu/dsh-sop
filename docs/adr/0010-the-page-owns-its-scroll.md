# The page owns its scroll inside the Host's frame

The Pipelines page is not an iframe: it renders into the Host's main panel, and that panel is a fixed-height box with `overflow: clip`. A page taller than that box is therefore **cut off**, not clipped-but-reachable — nothing scrolls it. That is not a layout nicety; it is the difference between a run whose parameters can be read and one whose last third does not exist.

**The browser half owns its own scroll.** `.dsh-pipeline-pageWrap` fills the frame it is given and scrolls inside it:

```css
.dsh-pipeline-pageWrap { height: 100%; min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
```

`overscroll-behavior: contain` keeps a wheel or a swipe at the end of the sheet from chaining into the Host's panes behind it. The right-sidebar panel already did the same (`.dsh-pipeline-root { height: 100%; overflow: auto }`); the page was the one surface that did not, and the omission showed up first on a phone, then on a desktop run sheet whose parameters could not be reached.

**This is the shell contract, not three separate fixes.** One scroll container per surface, and the two width-dependent rules that belong to it:

- **Below 40rem** every table that cannot fit restacks as a row of labelled fields (`td[data-label]`, head hidden) instead of scrolling sideways — the index table stays a table because it fits.
- **On a coarse pointer** controls grow to 40px with 48px of hit area behind them, and inputs reach 16px so a phone does not zoom the page on focus.

**Rejected.** Relying on the Host to scroll the page: the panel it gives us clips, and the Host's own panes are not ours to change. Rendering the page in an iframe: it would lose the Host's theme tokens, focus handling, and slot registrations — the plugin's whole integration.

**Guarded twice, because this failed silently once.** `tests/client-shell.spec.ts` asserts the rules themselves (no browser, runs in `pnpm test`), and `scripts/ui-check.mjs` mounts the real page inside a frame that clips exactly like the Host's, then measures the contract: the page scrolls by assignment and by a real touch drag, a stacked row carries every label, a coarse-pointer control is 40px on a 48px target. That check is `pnpm test:ui`; it skips, loudly, when no Chrome or `puppeteer-core` is present rather than pretending to pass.

**Consequence for anyone touching the sheet:** a surface that does not fill its frame and scroll itself is a bug even when it looks right in a tall screenshot — screenshots do not scroll.

**The report behind this decision is `issue/0001-the-page-could-not-scroll-on-a-phone.md`**: the symptom as the user hit it, the measurements, the fix and the commits. Decisions live here; incidents live there.
