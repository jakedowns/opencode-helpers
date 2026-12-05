# Example Sticky Header — Rune / PsychoScript

An iOS-style sticky section list for Rune, including the **push**: each section
header stays at the top while its rows scroll, and the next header pushes the
previous one out of the way.

Rune has no CSS `position: sticky`, so the demo computes it:

- every row has a fixed height (`ROW_H`) and every header `HEADER_H`, so the
  start of each section is known without layout measurement;
- `onScroll` records the offset;
- the body contains the real headers and rows in one `scrollY` column;
- one header is drawn **above** the scroll area, translated up by the amount the
  next section header has entered the top. As that next header reaches the top,
  the overlay is fully pushed out and the next one takes over.

The body is deliberately long (40 + 20 + 12 rows) so the effect is easy to try.

## Caveat

This works because the rows have fixed heights. The real Capabilities panel has
variable-height rows and the host exposes no layout measurement, so it uses a
simpler pinned header (the open section's header sits outside the scroller). A
true iOS push there needs host-level sticky support, or fixed-height rows.

## Install

From the repo root:

```sh
sh rune-helpers/install.sh example-sticky
```

Then enable **Example Sticky Header** in Rune's
**Settings › Extensions › Plugins** and open it from the side panel's **+** menu.

## Typecheck

```sh
node node_modules/typescript/lib/tsc.js --noEmit -p rune-helpers/example-sticky
```
