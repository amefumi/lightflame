# Test results and handoff notes (release 1)

This records the acceptance results, sample coverage, performance and known
limitations for release 1, as asked for in the release's handoff checklist.
Rerun everything with `node tests/run.js`
(see [Running the tests](#running-the-tests)); each run writes a full report to
`tests/output/report.md`.

## Environment

| Item | Value |
|---|---|
| OS | Linux 5.15, x86-64 |
| Browsers | Chromium 161.0.8219.4, Firefox 162.0.1 (headless, Playwright 1.66.1, 1500×950 viewport, device pixel ratio 1) |
| Node | v26.15.1 |
| Page | `lightflame.html` opened from `file://`, its Content-Security-Policy active |
| Network | every request blocked by the runner; `elixir.bootlin.com` answered by a local stub |

## Summary

| Suite | Chromium | Firefox | Node (core only) |
|---|---|---|---|
| Unit tests (`tests/unit.test.js`) | 37 pass | 37 pass | 29 pass, 8 skipped (SVG tests need `DOMParser`) |
| Acceptance AT-01 to AT-09 (real UI) | 9 pass | 9 pass | — |
| AT-10 on 10 real samples | 10 pass | 10 pass | — |

Unit tests cover parsing (folded and SVG), path selection and search coverage,
aggregation, context propagation and Bootlin URL construction. One unit test
parses SVG produced by the real `flamegraph.pl` when the runner gets
`--flamegraph=DIR`; it passed in both browsers.

## Acceptance tests

Every test runs in a fresh page. It also fails if the page logs an error, opens
a dialog, makes any network request, or shows `null`, `undefined` or `NaN`.

| ID | What was checked | Chromium | Firefox |
|---|---|---|---|
| AT-01 | Example loads: filename, format, `Total 100 samples`. Search `shared` lists 40, 25, 20 in that order; summary shows `3 paths` and `85.00%`. | Pass | Pass |
| AT-02 | Clicking the 25 row zooms to `ksoftirqd;handle_softirqs;net_rx_action;shared`, draws it full width and shows SoftIRQ. The list stays open with the row marked. Clicking the 20 row focuses the HardIRQ path. Back returns to the SoftIRQ view; Reset shows the whole profile. | Pass | Pass |
| AT-03 | Aggregate from the 25 row: center 85, callers send 40 / net_rx_action 25 / __handle_irq_event_percpu 20, callees free 35 / copy 30 / ack 20. Paths are listed. Returning to the graph keeps zoom, query and results. | Pass | Pass |
| AT-04 | Context colors: result chips read System call, SoftIRQ, HardIRQ. Sampled canvas pixels match the context colors, and `app;other` is Unknown (gray). The aggregate shows Mixed with System call 40, HardIRQ 20, SoftIRQ 25. Standard colors come back on toggle. | Pass | Pass |
| AT-05 | With version v6.6, `net_rx_action` produces `https://elixir.bootlin.com/linux/v6.6/ident/net_rx_action` (`target=_blank`, `rel=noopener noreferrer`). The new tab opens on that URL while the profile and view stay put. An invalid version is explained and not used. A manual symbol survives a version change, and an invalid one disables the link. | Pass | Pass |
| AT-06 | `root;f;f;leaf 7` + `root;f 3`: both occurrences are listed (10, 7) with coverage 100% and the inner one marked nested. The aggregate center is 10 with self 3, and callee f 7 → leaf 7. | Pass | Pass |
| AT-07 | SVG fixture with shuffled `<g>` order and a truncated label (`parent_func..`) whose parent is 100 with visible children 60 + 30. The full title is searchable, child paths are correct, and Self / unresolved 10 is drawn and labeled. The notice is shown, and `&lt;`/`&amp;` titles decode. | Pass | Pass |
| AT-08 | `main` and `work` are User space; `entry_SYSCALL_64_after_hwframe…ksys_read` is System call; the nested interrupt path is HardIRQ; sibling `vfs_read` returns to System call. Pixel colors match, and the inferred rule is named in the details. | Pass | Pass |
| AT-09 | Empty file, malformed XML, invalid folded (with line numbers) and a non-flamegraph SVG are refused with actionable messages and no graph. An SVG with `<script>`, `onload`, `<image>`, `<foreignObject>` and a link opens as data: nothing runs, nothing is mounted, no request is made, and an `<img …>` frame name shows as text. After a failure the previous profile stays open. A partly invalid file opens and lists the skipped lines by number. A later valid file opens. Dropping two files is refused; dropping one opens it. | Pass | Pass |
| AT-10 | All real samples, below. | Pass | Pass |

## AT-10: real samples

Ten real profiles from the project owner's perf captures were used. They are not
in the repository (see [samples/README.md](../samples/README.md)), so they are
identified here by ID and a generic description. Expectations were derived
independently by [tests/oracle.py](../tests/oracle.py). It reads the folded lines
directly, or the SVG titles and geometry, and rebuilds SVG ancestry by midpoint
containment, not the viewer's interval sweep.

For each file, the runner checks:

- the total
- the frame count
- the number of root-to-match paths, the top three paths and weights, and coverage for a representative symbol
- that the first result is focused and drawn
- the Bootlin URL
- the aggregate center and its top five immediate callers and callees
- that every occurrence of the representative symbol has the expected context
- context toggling, Reset and Back

Every check matched in both browsers.

| ID | Input | Size | Total weight | Frames | Symbol | Paths | Coverage (= aggregate center) | Context of all occurrences |
|---|---|---|---|---|---|---|---|---|
| S1 | folded: TCP receive benchmark, client process | 4,171,314 B | 704,779,558,855 | 25,854 | `net_rx_action` | 442 | 422,277,124,190 | SoftIRQ |
| S2 | SVG of S1 | 1,218,593 B | 704,779,558,855 | 6,126 | `net_rx_action` | 133 | 415,076,144,630 | SoftIRQ |
| S3 | folded: GPU collective benchmark, shared TX worker core | 1,951,009 B | 192,913,651,790 | 15,136 | `net_rx_action` | 354 | 111,534,797,329 | SoftIRQ |
| S4 | SVG of S3 | 2,694,906 B | 192,913,651,790 | 13,597 | `net_rx_action` | 321 | 111,017,898,736 | SoftIRQ |
| S5 | folded: GPU collective benchmark, RX worker core | 961,187 B | 95,038,987,149 | 7,600 | `net_rx_action` | 177 | 41,186,591,182 | SoftIRQ |
| S6 | folded with `_[k]` (`stackcollapse-perf.pl --kernel` on S5's `perf script` output) | 1,136,067 B | 95,038,987,149 | 7,600 | `net_rx_action_[k]` | 177 | 41,186,591,182 | SoftIRQ |
| S7 | SVG of S5 | 1,236,048 B | 95,038,987,149 | 6,204 | `net_rx_action` | 152 | 40,993,011,737 | SoftIRQ |
| S8 | folded: proxy thread core, mostly user space | 228,519 B | 237,462,461,969 | 1,877 | `net_rx_action` | 42 | 3,141,441,236 | SoftIRQ |
| S9 | SVG of S8 | 182,081 B | 237,462,461,969 | 848 | `net_rx_action` | 19 | 2,683,641,934 | SoftIRQ |
| S10 | SVG only: older capture, mostly user space | 38,072 B | 237,743,576,766 | 121 | `do_syscall_64` | 1 | 79,621,854 | System call |

Weights are perf event periods, not sample counts, so totals reach 10^11. They
stay well below 2^53 and are exact.

The Bootlin URL was checked for every file, for example
`https://elixir.bootlin.com/linux/v6.6/ident/net_rx_action`. For S6 the URL
drops the `_[k]` annotation.

### Paired inputs from the same capture

| Pair | Result |
|---|---|
| S2 vs S1 | Totals equal. All 6,126 SVG paths exist in the folded tree. One frame differs: `flamegraph.pl` split `tcp_schedule_loss_probe` into two sibling frames, because the line `…;tcp_schedule_loss_probe 15380412` sorts before `…;tcp_schedule_loss_probe.part.0;…`, which sorts before `…;tcp_schedule_loss_probe;…`. The 0.03 px copy was omitted, so its 15,380,412 is correctly reported in the parent's Self / unresolved (the two frames reported as differing). Narrow omitted frames hide 14.73% of the total weight in this SVG. Contexts agree on every frame. |
| S4 vs S3 | Totals and all 13,597 frame weights equal. Every Self / unresolved equals folded self + omitted children. Omitted frames hide 2.42%. Contexts agree on every frame. |
| S7 vs S5 | Totals and all 6,204 frame weights equal. Self / unresolved exact. Omitted 2.85%. Contexts agree. |
| S9 vs S8 | Totals and all 848 frame weights equal. Self / unresolved exact. Omitted 2.36%. Contexts agree. |
| S6 vs S5 | Same totals and frames. 7,595 frames share a context. 5 move from User space to Unknown, 92,229,463 self weight (0.10%). These are incomplete stacks, where perf recorded a kernel frame such as `__switch_to_[k]` or `sync_regs_[k]` directly under a user frame with no entry frame. With `_[k]` they are labeled "Incomplete stack"; without annotations they can only inherit the user context (see limitations). |

## Performance

All timings are in milliseconds, Chromium / Firefox:

- **Import**: parse, build the tree and contexts, and first render, after the file is read.
- **Search**: exact symbol search, including the result list.
- **Aggregate**: building and drawing the sandwich.

| ID | Size | Frames | Import | Search | Aggregate |
|---|---|---|---|---|---|
| S1 (largest folded) | 4.2 MB | 25,854 | 140 / 135 | 8.4 / 15 | 42 / 63 |
| S4 (largest SVG) | 2.7 MB | 13,597 | 434 / 413 | 9.4 / 10 | 40 / 49 |
| S2 | 1.2 MB | 6,126 | 229 / 206 | 5.7 / 8 | 36 / 48 |
| S7 | 1.2 MB | 6,204 | 214 / 210 | 6.2 / 9 | 32 / 51 |
| S3 | 2.0 MB | 15,136 | 107 / 77 | 8.8 / 14 | 48 / 52 |
| S5 | 0.96 MB | 7,600 | 81 / 53 | 8.5 / 10 | 37 / 48 |
| S6 | 1.1 MB | 7,600 | 78 / 59 | 7.8 / 9 | 36 / 50 |
| S8 | 0.23 MB | 1,877 | 52 / 33 | 2.6 / 5 | 29 / 30 |
| S9 | 0.18 MB | 848 | 91 / 53 | 2.3 / 2 | 21 / 16 |
| S10 | 0.04 MB | 121 | 52 / 26 | 0.4 / 1 | 14 / 19 |

SVG import is dominated by XML parsing (about 0.15 ms per KB). Ancestry
reconstruction sorts each row and sweeps it once (O(n log n)), and never compares
rectangles pairwise. A full redraw of the largest profiles takes 20–35 ms.

## Known limitations

- **SVG fidelity.** `flamegraph.pl` drops frames narrower than its minimum width (0.1 px by default) and strips `_[k]` annotations. Dropped weight stays in the parent as Self / unresolved: up to 14.7% of the total in S2. Search and aggregation see recoverable frames only, and contexts in SVGs rest on symbol names alone.
- **Split frames.** `flamegraph.pl` can split one call path into two sibling frames when a similarly named sibling sorts between its stack lines. Visible copies are merged back into one path and reported; an omitted copy stays in Self / unresolved.
- **Flame charts and differential SVGs.** These import as plain flame graphs: repeated siblings are merged (time order is lost) and delta percentages are ignored, with a warning. Differential folded files are refused.
- **Incomplete stacks without annotations.** A kernel frame recorded directly under a user frame, with no entry frame, inherits User space (shown as inferred). Use `stackcollapse-perf.pl --kernel` to get these labeled Unknown instead.
- **Context rules are name based and x86-64 only.** Entry points renamed in other kernel versions need new names in the `RULES` table in `lightflame.html`. Stacks with arm64 entry symbols produce a warning and mostly Unknown contexts.
- **The first frame is treated as the process (comm) root**, as `stackcollapse-perf.pl` writes it. For folded files whose first frame is a real function, that frame gets no context of its own and no Bootlin link (a manual lookup still works).
- **Narrow frames are not drawn.** Frames narrower than 0.2 px at the current zoom are skipped when drawing, though they remain searchable. Focusing a search result zooms so it is drawn.
- **Bootlin** shows upstream source for the chosen tag and lists definitions and references of the identifier. It cannot confirm offline that the symbol exists in that version.

## Tests that could not run, or ran in a reduced form

- **Bootlin was not contacted.** The URL, link attributes and the new tab's URL were verified against a local stub.
- **Drag and drop** was exercised with synthetic `DataTransfer` drop events; dragging from a desktop file manager was not automated.
- **Only Chromium and Firefox on Linux, at device pixel ratio 1**, were tested. Safari, Windows/macOS builds and high-DPI rendering were not.
- **The real samples are not in the public repository.** AT-10 is reproducible by placing profiles in `samples/` and running the suite.

## Running the tests

```sh
cd tests
npm install                                   # installs Playwright (test-only)
npx playwright install chromium firefox
node run.js                                   # unit + acceptance + samples/
node run.js --node-only                       # core unit tests, no browser
node run.js --flamegraph=/path/to/FlameGraph  # also test real flamegraph.pl output
python3 fixtures/make_fixtures.py             # regenerate synthetic fixtures
```

The runner exits non-zero on any failure and writes `tests/output/report.md` and
`report.json`.
