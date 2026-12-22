# LightFlame

Use it online at **https://amefumi.github.io/lightflame/**

A lightweight, offline viewer for Linux `perf` flame graphs. Open an existing
FlameGraph SVG, a folded stack file or `perf script` output, and LightFlame lets you:

- find every path to a function
- compare its callers and callees across those paths
- see whether frames ran in user space, a system call, HardIRQ, SoftIRQ or other kernel work
- see where inside a function its self time was spent, by instruction offset and source line (`perf script` input)
- jump to the kernel symbol in [Bootlin Elixir](https://elixir.bootlin.com/)

The whole tool is one HTML file. It runs from disk with no server, build step
or framework, and your profile never leaves the browser.

![Flame graph of a real RX worker core profile in context colors, with net_rx_action matches highlighted](docs/images/flame-graph.png)

## Quick start

Use the [hosted page](https://amefumi.github.io/lightflame/), or offline:

1. Download [`lightflame.html`](lightflame.html).
2. Open it in a current Chromium-based browser or Firefox (double-click works; `file://` is fine).
3. Drop a `.svg`, `.folded` or `perf script` file on the page, or click **Open…**.

**Example** loads a random real profile from [`samples/`](samples/) on the
hosted page (click again for another one); the **Samples…** menu next to it
picks a specific one. The address then names the sample, so a link such as
[`?sample=devmem-iouring-client-1conn.perf`](https://amefumi.github.io/lightflame/?sample=devmem-iouring-client-1conn.perf)
opens it directly. That sample is `perf script` output, which shows Self by
offset. Opened from disk it loads a small
built-in example instead, since a local page cannot read other local files.

The hosted page is the same file. It still reads and analyzes your profile
inside your browser; nothing is uploaded to GitHub or anywhere else.

To produce input from a perf recording:

```sh
perf record -F 99 -a -g -- sleep 30
perf script > out.perf                                 # open this directly: adds Self by offset
stackcollapse-perf.pl --kernel out.perf > out.folded   # or fold it (keeps _[k] annotations)
flamegraph.pl out.folded > out.svg                     # an SVG also works
```

`perf script` output gives the most detail: the same call tree as the folded
stacks, plus the instruction offset of every sample (see
[perf script input](#perf-script-input)). Folded stacks come next; the folding
step uses Brendan Gregg's [FlameGraph](https://github.com/brendangregg/FlameGraph)
scripts. A FlameGraph SVG works without regeneration, but it is a
reconstruction (see [SVG input](#svg-input)).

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

**Self by offset** (`perf script` input). Flame graphs show how much time a
function spent in itself, but not where inside it. With `perf script` output,
the details of a function show at which offsets from its start the samples
landed, such as `net_devmem_put_net_iov+0x1f`: a bar per offset across the
function's bytes, and a table sorted by weight. **Whole function** adds up every
path that ends in the function; **This path** keeps only the selected
occurrence. The Aggregate view shows the whole function.

The offset is the sampled instruction pointer. With most events the cost
belongs to an instruction just before it (skid), so read a hot offset as
"around here". When perf had debug info, inlined functions appear as their own
frames; their offsets count from the function they were inlined into, and the
panel says so.

For source lines, LightFlame writes a `scripts/faddr2line` command for the
function's sampled offsets. Run it in your kernel build tree and paste the
output back: the panel then lists the hot lines of the function, adding up
offsets that map to the same line, and shows each offset's inline chain (for
example `devmem.c:354` via `refcount.h:394`). Kernel paths link to Bootlin at
the selected version. The output is only right if your `vmlinux` (or module) is
the exact build that was profiled. LightFlame cannot check that, but it warns
when a sampled offset lies past the end of the function in your build, which
proves a mismatch. Source lines added by `perf script -F +srcline` are shown
too (innermost line only).

![Self by offset for net_devmem_put_net_iov in the test fixture, with source lines from faddr2line applied](docs/images/self-by-offset.png)

**Linux source.** **Open in Bootlin** opens
`https://elixir.bootlin.com/linux/{version}/ident/{symbol}` in a new tab. Choose
or type the version (`latest`, `v6.6`, `v6.10-rc3`, …) in the header; the
choice stays visible and is remembered.

For the lookup only, annotations, offsets and compiler suffixes are removed:
`net_rx_action.isra.0_[k]` looks up `net_rx_action`. Process-name roots,
`[unknown]` frames and raw addresses are skipped. You can always edit the symbol
for a manual lookup. Bootlin shows upstream Linux, so a vendor kernel may
differ.

## perf script input

LightFlame builds the call tree from `perf script` text the way
`stackcollapse-perf.pl --kernel` folds it: the same sample and frame patterns,
period weights, only the first event in the file (others are skipped and
reported), and the same name tidying, so the flame graph matches the folded
file. It differs on purpose in two places: frames from kernel modules (`.ko`)
are annotated `_[k]` too, and `[vdso]` / `[vsyscall]` frames, which run in user
mode, are not.

Recordings without `-g` (one line per sample) also open; each sample sits
directly under its process name. A 7 MB `perf script` file with about 5,000
samples opens in about 0.25 s, an 83 MB one with 45,000 samples in about 1.7 s.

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
- Self by offset needs `perf script` input, and source lines need the exact build that was profiled.
- Context rules are name based and x86-64 only.
- Without `_[k]` annotations, a kernel frame recorded directly under a user frame inherits User space.
- Live capture, binary `perf.data`, differential profiles and time-series views are out of scope.

## License

[MIT](LICENSE)
