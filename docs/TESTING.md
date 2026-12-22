# Test results and handoff notes (release 1)

This records the acceptance results, sample coverage, performance and known
limitations for release 1, as asked for in the release's handoff checklist. It
was updated when `perf script` input and Self by offset were added (see
[perf script input and Self by offset](#perf-script-input-and-self-by-offset)).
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
| Unit tests (`tests/unit.test.js`) | 45 pass | 45 pass | 37 pass, 8 skipped (SVG tests need `DOMParser`) |
| Acceptance AT-01 to AT-09 and AT-11 to AT-13 (real UI) | 12 pass | 12 pass | — |
| AT-10 on 10 real samples | 10 pass | 10 pass | — |
| `samples/index.json` matches the sample files | — | — | pass |
| perf script checks: fixture, the `.perf` sample and 5 more real files ([below](#perf-script-input-and-self-by-offset)) | — | — | 7 pass |

Unit tests cover parsing (folded, SVG and `perf script`), path selection and
search coverage, aggregation, context propagation, self by offset, faddr2line
output and Bootlin URL construction. One unit test parses SVG produced by the
real `flamegraph.pl` when the runner gets `--flamegraph=DIR`; it passed in both
browsers.

## Acceptance tests

Every test runs in a fresh page. It also fails if the page logs an error, opens
a dialog, makes any network request, or shows `null`, `undefined`, `NaN` or
`[object …]` (a value rendered as text instead of as an element).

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
| AT-11 | **Example** button (added after release 1 scope). Opened from disk, it loads the built-in example and explains why. On a fake https origin served from the repository, as on GitHub Pages, the site root redirects to the viewer. Three clicks then load three listed samples, each different from the previous one, and the notice names the file. Only the same origin is contacted. | Pass | Pass |
| AT-12 | **perf script input** (added after release 1). The fixture opens as `perf script · 19 samples · _[k]`, `Total 1,432 cycles:P`, with the skipped second event reported. `net_devmem_put_net_iov` has paths 850 and 150. Self by offset lists +0x1f 79.00%, +0x0 8.00%, +0xe 6.40%, +0x24 4.20%, +0x12 2.40%, with one bar per offset and a tooltip; This path gives +0x1f 81.18%. The faddr2line command is exact and Copy gives feedback. Pasting the real faddr2line output gives `devmem.c:354` 92.00% and `devmem.c:353` 8.00% (92.94% / 7.06% on the path), the inline chain per offset, the size `+0x90 (end)`, and Bootlin source links that follow the version. Selecting a row marks its bar. Output from a build where the function is shorter shows a visible warning; Clear removes the lines. The sandwich center shows the whole function; a module function's command names its `.ko` in the build tree; folded input explains what is needed. | Pass | Pass |
| AT-13 | **Samples menu and links** (added after release 1). Opened from disk, no menu is shown. Served from the fake origin, the menu lists every sample in `index.json`, grouped as perf script, folded and SVG. Choosing the `.perf` sample loads it, resets the menu, names it in the notice and puts `?sample=<file>` in the address. A `?sample=` link to the site root is forwarded with its query and opens that sample. Opening your own file removes `?sample=`. An unknown name is explained and loads nothing. | Pass | Pass |

## AT-10: real samples

Ten real profiles from the project owner's perf captures are in
[samples/](../samples/) and listed in [samples/index.json](../samples/index.json).
Below they are referred to as S1–S10. An eleventh sample,
`devmem-iouring-client-1conn.perf`, is `perf script` output; it is checked with
the other perf script files (see
[perf script input and Self by offset](#perf-script-input-and-self-by-offset)). Expectations were derived independently by
[tests/oracle.py](../tests/oracle.py). It reads the folded lines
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

| ID | File | Size | Total weight | Frames | Symbol | Paths | Coverage (= aggregate center) | Context of all occurrences |
|---|---|---|---|---|---|---|---|---|
| S1 | `devmem-kperf-client-4c4t4s.folded` | 4,171,314 B | 704,779,558,855 | 25,854 | `net_rx_action` | 442 | 422,277,124,190 | SoftIRQ |
| S2 | `devmem-kperf-client-4c4t4s.svg` (SVG of S1) | 1,218,593 B | 704,779,558,855 | 6,126 | `net_rx_action` | 133 | 415,076,144,630 | SoftIRQ |
| S3 | `tcpx-csb-sharedworker-core31.folded` | 1,951,009 B | 192,913,651,790 | 15,136 | `net_rx_action` | 354 | 111,534,797,329 | SoftIRQ |
| S4 | `tcpx-csb-sharedworker-core31.svg` (SVG of S3) | 2,694,906 B | 192,913,651,790 | 13,597 | `net_rx_action` | 321 | 111,017,898,736 | SoftIRQ |
| S5 | `tcpx-allreduce-rxworker-core119.folded` | 961,187 B | 95,038,987,149 | 7,600 | `net_rx_action` | 177 | 41,186,591,182 | SoftIRQ |
| S6 | `tcpx-allreduce-rxworker-core119.kernel.folded` (S5 folded with `--kernel`) | 1,136,067 B | 95,038,987,149 | 7,600 | `net_rx_action_[k]` | 177 | 41,186,591,182 | SoftIRQ |
| S7 | `tcpx-allreduce-rxworker-core119.svg` (SVG of S5) | 1,236,048 B | 95,038,987,149 | 6,204 | `net_rx_action` | 152 | 40,993,011,737 | SoftIRQ |
| S8 | `tcpx-allreduce-proxy-core1.folded` (mostly user space) | 228,519 B | 237,462,461,969 | 1,877 | `net_rx_action` | 42 | 3,141,441,236 | SoftIRQ |
| S9 | `tcpx-allreduce-proxy-core1.svg` (SVG of S8) | 182,081 B | 237,462,461,969 | 848 | `net_rx_action` | 19 | 2,683,641,934 | SoftIRQ |
| S10 | `nccl-tcpx-txcore0-2026may.svg` (SVG only, mostly user space) | 38,072 B | 237,743,576,766 | 121 | `do_syscall_64` | 1 | 79,621,854 | System call |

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

## perf script input and Self by offset

LightFlame reads `perf script` text directly and keeps the offset of every
sample's leaf frame. Three things are checked outside the viewer by
`node tests/run.js`, for the fixture on every run and for any real file passed
with `--perf-script=FILE,...`:

- **Call tree.** With `--flamegraph=DIR`, `stackcollapse-perf.pl` folds the same
  file, and every path and weight must be equal once `_[k]` is removed. Against
  `stackcollapse-perf.pl --kernel`, `_[k]` may differ only on kernel-module
  (`.ko`) symbols, which LightFlame annotates, and on `[vdso]` symbols, which it
  does not.
- **Offsets.** [tests/perfscript_oracle.py](../tests/perfscript_oracle.py) sums
  leaf-frame periods per (symbol, DSO, offset) from the text, sharing no code
  with the viewer. Every weight must match. When perf had debug info, a sample
  can end in an inlined function (`func+0x5f (inlined)`); its offset counts
  from the function it was inlined into, the first real frame at the same
  address, and both sides attribute it there.
- **Accounting.** For every frame, its offsets (plus the weight without an
  offset) add up to its self weight.

| File | Size | Samples | Frames | Tree vs stackcollapse-perf.pl | `_[k]` vs `--kernel` | Offsets vs oracle |
|---|---|---|---|---|---|---|
| `tests/fixtures/perf-script.perf` (synthetic) | 16,271 B | 19 | 47 | all 47 paths equal | 3 module, 1 vDSO symbol | 10 weights equal |
| `samples/devmem-iouring-client-1conn.perf`: devmem io_uring client, Linux 6.18.20 | 6,862,130 B | 5,163 | 2,092 | all 2,092 paths equal | 44 module, 1 vDSO symbol | 2,676 weights equal |
| Capture of S5 (`perf_core_119.perf`, with inlined frames) | 15,005,506 B | 11,235 | 7,600 | all 7,600 paths equal | 46 module symbols | 2,777 weights equal |
| Capture of S8 (`perf_core_1.perf`, mostly user space, C++) | 15,187,849 B | 11,948 | 1,877 | all 1,877 paths equal | 34 module, 1 vDSO symbol | 1,399 weights equal |
| Capture of S3 (`perf_core_31.perf`) | 22,548,850 B | 11,258 | 15,136 | all 15,136 paths equal | 41 module, 1 vDSO symbol | 2,369 weights equal |
| User-space test program recorded on the test machine, `perf script -F +srcline` | 377,902 B | 2,562 | 15 | all 15 paths equal | none | 19 weights equal |
| The same program recorded without `-g` | 187,893 B | 1,270 | 8 | stackcollapse-perf.pl folds nothing | — | 20 weights equal |

The captures of S3, S5 and S8 give the same frame counts as those samples,
which `stackcollapse-perf.pl` folded from these files. Apart from the
io_uring sample, the real captures are not in the repository. In that sample
the path of one locally built binary was replaced by `/opt/kperf/server`;
LightFlame reads the same tree, weights and offsets from it as from the
original capture. The `perf script` file of S1's
capture (81 MB, 45,093 samples) gives the same 25,854 frames as
`samples/devmem-kperf-client-4c4t4s.folded`, with identical weights and total
704,779,558,855.

Source lines were checked once by hand on the kernel profile. The generated
command for `net_devmem_put_net_iov` was run in the matching 6.18.20 build tree
(46 s, almost all of it reading the 406 MB `vmlinux`), and its output gave
`net/core/devmem.c:354` 92.1% and `:353` 7.9%, the same as an independent
`llvm-symbolizer` run. That output is the `faddr2line-devmem.txt` fixture.

Import of real `perf script` files (parse / first render, ms, Chromium / Firefox):

| File | Size | Samples | Frames | Parse | Render | Self by offset panel |
|---|---|---|---|---|---|---|
| io_uring sample above | 6.9 MB | 5,163 | 2,092 | 241 / 228 | 22 / 22 | 19 / 22 |
| Largest local capture (devmem kperf baseline client) | 83 MB | 45,617 | 17,443 | 1,621 / 1,741 | 28 / 24 | 15 / 21 |

## Performance

All timings are in milliseconds, Chromium / Firefox:

- **Import**: parse, build the tree and contexts, and first render, after the file is read.
- **Search**: exact symbol search, including the result list.
- **Aggregate**: building and drawing the sandwich.

| ID | Size | Frames | Import | Search | Aggregate |
|---|---|---|---|---|---|
| S1 (largest folded) | 4.2 MB | 25,854 | 134 / 118 | 8.6 / 17 | 55 / 61 |
| S4 (largest SVG) | 2.7 MB | 13,597 | 433 / 408 | 8.7 / 9 | 38 / 45 |
| S2 | 1.2 MB | 6,126 | 224 / 209 | 5.8 / 8 | 37 / 51 |
| S7 | 1.2 MB | 6,204 | 227 / 214 | 6.2 / 9 | 29 / 43 |
| S3 | 2.0 MB | 15,136 | 97 / 77 | 8.0 / 15 | 46 / 52 |
| S5 | 0.96 MB | 7,600 | 87 / 54 | 7.5 / 9 | 37 / 45 |
| S6 | 1.1 MB | 7,600 | 83 / 65 | 7.4 / 12 | 37 / 71 |
| S8 | 0.23 MB | 1,877 | 45 / 32 | 2.6 / 7 | 23 / 32 |
| S9 | 0.18 MB | 848 | 70 / 52 | 1.4 / 4 | 14 / 21 |
| S10 | 0.04 MB | 121 | 41 / 25 | 0.4 / 1 | 13 / 18 |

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
- **Self by offset needs `perf script` input.** Folded stacks and SVGs no longer contain offsets.
- **An offset is where the sample landed, not necessarily the costly instruction.** Even precise events tend to land just after the instruction that stalled.
- **Source lines are only right for the exact build that was profiled.** LightFlame cannot check that. It warns only when a sampled offset lies past the end of the function in the pasted output, which proves a mismatch.
- **Inlined frames without their function.** perf sometimes prints an inlined frame without the frame of the function it was inlined into; its offset has no known base, so those samples count as "no offset".
- **Functions that share a name.** Offsets of different kernel functions with the same name (static functions) are mixed in one table; the panel says so when their start addresses differ. faddr2line then lists every match, and the first is shown.
- **C++ and Rust user-space symbols.** perf prints demangled names and the tidied frame name drops the argument list, so the generated faddr2line command may not find such a symbol, which faddr2line looks up by its symbol-table name.
- **Large `perf script` files are parsed on the page's main thread**: an 83 MB file blocks the page for about 1.7 s.

## Tests that could not run, or ran in a reduced form

- **Bootlin was not contacted.** The URL, link attributes and the new tab's URL were verified against a local stub.
- **Drag and drop** was exercised with synthetic `DataTransfer` drop events; dragging from a desktop file manager was not automated.
- **Only Chromium and Firefox on Linux, at device pixel ratio 1**, were tested. Safari, Windows/macOS builds and high-DPI rendering were not.
- **GitHub Pages itself** was not tested; AT-11 serves the repository from a fake https origin inside the browser instead.
- **The clipboard** was not checked: headless browsers may refuse it, so AT-12 checks only that Copy gives feedback (copied, or a prompt to copy by hand).
- **faddr2line is not run by the test suite.** The fixture is its real output, captured once from a 6.18.20 build tree.

## Running the tests

```sh
cd tests
npm install                                   # installs Playwright (test-only)
npx playwright install chromium firefox
node run.js                                   # unit + acceptance + samples/
node run.js --node-only                       # core unit tests, no browser
node run.js --flamegraph=/path/to/FlameGraph  # also test real flamegraph.pl output,
                                              # and perf script trees against stackcollapse-perf.pl
node run.js --perf-script=a.perf,b.perf       # also check real perf script files
python3 fixtures/make_fixtures.py             # regenerate synthetic fixtures
```

The runner exits non-zero on any failure and writes `tests/output/report.md` and
`report.json`.
