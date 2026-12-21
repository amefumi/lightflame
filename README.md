# LightFlame

Use it online at **https://amefumi.github.io/lightflame/**

A lightweight, offline viewer for Linux `perf` flame graphs. Open an existing
FlameGraph SVG or a folded stack file, and LightFlame lets you:

- find every path to a function
- compare its callers and callees across those paths
- see whether frames ran in user space, a system call, HardIRQ, SoftIRQ or other kernel work
- jump to the kernel symbol in [Bootlin Elixir](https://elixir.bootlin.com/)

The whole tool is one HTML file. It runs from disk with no server, build step
or framework, and your profile never leaves the browser.

![Flame graph of a real RX worker core profile in context colors, with net_rx_action matches highlighted](docs/images/flame-graph.png)

## Quick start

Use the [hosted page](https://amefumi.github.io/lightflame/), or offline:

1. Download [`lightflame.html`](lightflame.html).
2. Open it in a current Chromium-based browser or Firefox (double-click works; `file://` is fine).
3. Drop a `.svg` or `.folded` file on the page, or click **Open…**.

**Example** loads a random real profile from [`samples/`](samples/) on the
hosted page (click again for another one). Opened from disk it loads a small
built-in example instead, since a local page cannot read other local files.

The hosted page is the same file. It still reads and analyzes your profile
inside your browser; nothing is uploaded to GitHub or anywhere else.

To produce input from a perf recording with Brendan Gregg's
[FlameGraph](https://github.com/brendangregg/FlameGraph) scripts:

```sh
perf record -F 99 -a -g -- sleep 30
perf script > out.perf
stackcollapse-perf.pl --kernel out.perf > out.folded   # best input: keeps _[k] annotations
flamegraph.pl out.folded > out.svg                     # an SVG also works
```

Folded stacks give the most accurate results. A FlameGraph SVG works without
regeneration, but it is a reconstruction (see [SVG input](#svg-input)).

## Features

**Explore.** Frame width is inclusive weight. Hover or select a frame to see its
full symbol, weight, share of the profile, self weight and execution context.
Click to zoom, Shift+click to select without zooming. **Reset zoom** shows the
whole profile and **← Back** (or Backspace) returns to the previous view.

**Search.** The search box covers the entire profile, including frames outside
the current zoom and labels too narrow to draw. It is case-insensitive and
matches substrings; tick **Exact symbol** for an exact name. Exact matching
ignores `_[k]`-style annotations but never merges compiler variants such as
`.isra.0`.

Each result is one distinct root-to-match path with its ancestors, weight and
percentage, sorted by weight. The summary shows how much of the profile the
matches cover, counting each sample once even in recursive stacks. Clicking a
result zooms to that exact occurrence and keeps the list open, so you can step
through paths.

**Aggregate (sandwich view).** **Aggregate** on a result, or **Aggregate this
function** on a frame, collects every occurrence of the symbol. The function
sits in the center with callers above and callees below, immediate neighbors
nearest the center, identical branches merged and both sides scaled to the
center.

Recursion uses the outermost occurrence on each stack, so the center counts
each sample once and deeper recursive calls stay visible below it. Samples that
end at the function are shown as its self weight. A list of the individual
paths stays available, because merged totals cannot show which caller went with
which callee. Callers that were interrupted rather than calling are marked.

![Sandwich view of tcp_data_queue, called both from SoftIRQ packet processing and from the recvmsg backlog in a system call](docs/images/sandwich.png)

**Execution contexts.** **Context colors** classifies each frame along its
original root-to-leaf path:

| Context | Color | Typical evidence |
|---|---|---|
| User space | blue | `main`, `start_thread`, glibc `__GI_*`, `[libc.so.6]`, `_[j]`, or a caller of `entry_SYSCALL_64*` |
| System call | green | `entry_SYSCALL_64_after_hwframe`, `do_syscall_64`, `__x64_sys_*` |
| HardIRQ | red | `asm_common_interrupt`, `asm_sysvec_*`, `__handle_irq_event_percpu`, NMI entry |
| SoftIRQ | orange | `handle_softirqs`, `__do_softirq`, handlers such as `net_rx_action` |
| Other kernel | purple | kernel threads (`kthread`, `worker_thread`), the idle path, page faults from user space, threaded IRQs |
| Unknown | gray | no, conflicting or incomplete evidence |

A context carries into descendants until a stronger boundary appears, and
siblings return to their parent's context. A HardIRQ inside a syscall, or
SoftIRQ processing on interrupt exit, is therefore labeled correctly, and
`irqentry_exit` returns to the interrupted context.

Kernel annotations (`_[k]`) establish the kernel domain but not which kernel
context. A missing annotation never proves user space. Every label names the
rule that set it, or the boundary it was inherited from. When an aggregate
combines contexts it shows a "Mixed" indicator and a weight breakdown. The rules
target x86-64 and live in the `RULES` table in `lightflame.html`, with
architecture-specific names kept separate.

**Linux source.** **Open in Bootlin** opens
`https://elixir.bootlin.com/linux/{version}/ident/{symbol}` in a new tab. Choose
or type the version (`latest`, `v6.6`, `v6.10-rc3`, …) in the header; the
choice stays visible and is remembered.

For the lookup only, annotations, offsets and compiler suffixes are removed:
`net_rx_action.isra.0_[k]` looks up `net_rx_action`. Process-name roots,
`[unknown]` frames and raw addresses are skipped. You can always edit the symbol
for a manual lookup. Bootlin shows upstream Linux, so a vendor kernel may
differ.

## SVG input

LightFlame reads SVGs made by `flamegraph.pl`, including icicle layouts. It
parses the file as detached XML and takes each frame's full title, count,
position and color. It rebuilds the call tree from rows and horizontal
containment, tolerating coordinate rounding and any element order. Ambiguous
parents, inconsistent counts and frames that cannot be placed are reported
under **Import notes**.

An SVG is a lossy copy of the profile, and a persistent notice says so:

- frames narrower than the generator's minimum width are missing
- `_[k]` annotations are stripped
- coordinates are rounded

Weight a parent has beyond its visible children is shown as **Self /
unresolved**: missing descendants and true self samples cannot be told apart.
The original SVG colors are kept in standard color mode.

## Development

Please use a coding agent for further development.

## Limitations

These are listed in detail in [docs/TESTING.md](docs/TESTING.md#known-limitations):

- SVG input loses narrow frames and annotations.
- Context rules are name based and x86-64 only.
- Without `_[k]` annotations, a kernel frame recorded directly under a user frame inherits User space.
- Live capture, binary `perf.data`, differential profiles and time-series views are out of scope.

## License

[MIT](LICENSE)
