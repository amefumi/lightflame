# LightFlame

Use it online at **https://amefumi.github.io/lightflame/**

LightFlame is a viewer for Linux `perf` flame graphs in a single HTML file. It
opens `perf script` output, folded stacks and FlameGraph SVGs, and lets you:

- find every path to a function
- compare its callers and callees across those paths
- see which context each frame ran in: user space, a system call, HardIRQ, SoftIRQ or other kernel work
- see where inside a function its self time went, by instruction offset and source line
- jump to a kernel symbol in [Bootlin Elixir](https://elixir.bootlin.com/)

It runs from disk with no server, build step or framework, and your profile
never leaves the browser.

![Flame graph of a real RX worker core profile in context colors, with net_rx_action matches highlighted](docs/images/flame-graph.png)

## Quick start

1. Open the [hosted page](https://amefumi.github.io/lightflame/), or download
   [`lightflame.html`](lightflame.html) and open it in a Chromium-based browser
   or Firefox.
2. Drop a `perf script`, `.folded` or `.svg` file on the page, or click **Open…**.

To try it without a profile, use the hosted page: **Example** loads a random
real profile from [`samples/`](samples/) and **Samples…** picks a specific one.
A sample can be linked directly, as in
[`?sample=devmem-iouring-client-1conn.perf`](https://amefumi.github.io/lightflame/?sample=devmem-iouring-client-1conn.perf).
Opened from disk, **Example** loads a small built-in profile.

### Recording a profile

```sh
perf record -F 99 -a -g -- sleep 30
perf script > out.perf                                 # best input: adds Self by offset
stackcollapse-perf.pl --kernel out.perf > out.folded   # folded stacks, with _[k] annotations
flamegraph.pl out.folded > out.svg                     # FlameGraph SVG
```

LightFlame opens any of the three files; [Input formats](#input-formats)
compares them. The two scripts come from Brendan Gregg's
[FlameGraph](https://github.com/brendangregg/FlameGraph).

## Features

### Explore

Frame width is inclusive weight. Hover or select a frame to see its full
symbol, weight, share of the profile, self weight and execution context.

- Click zooms; Shift+click selects without zooming.
- **Reset zoom** shows the whole profile.
- **← Back** (or Backspace) returns to the previous view.

### Search

The search box covers the entire profile, including frames outside the current
zoom and frames too narrow to label. It matches case-insensitive substrings;
tick **Exact symbol** for an exact name. Exact matching ignores `_[k]`
annotations and keeps compiler variants such as `.isra.0` distinct.

Each result is one distinct root-to-match path with its weight and percentage,
sorted by weight. The summary shows how much of the profile the matches cover,
counting each sample once. Clicking a result zooms to that occurrence and keeps
the list open, so you can step through the paths.

### Aggregate (sandwich view)

**Aggregate** on a search result, or **Aggregate this function** on a frame,
merges every occurrence of a symbol into one view: the function in the center,
callers above and callees below, with immediate neighbors nearest the center.

- Recursive stacks use the outermost occurrence, so each sample counts once and
  the deeper calls appear among the callees.
- Samples that end in the function are its self weight.
- The individual paths stay listed, showing which caller went with which callee.
- Callers that were interrupted rather than calling are marked.

![Sandwich view of tcp_data_queue, called both from SoftIRQ packet processing and from the recvmsg backlog in a system call](docs/images/sandwich.png)

### Execution contexts

**Context colors** colors each frame by the context it ran in, decided along
its root-to-leaf path:

| Context | Color | Typical evidence |
|---|---|---|
| User space | blue | `main`, `start_thread`, glibc `__GI_*`, `[libc.so.6]`, `_[j]`, or a caller of `entry_SYSCALL_64*` |
| System call | green | `entry_SYSCALL_64_after_hwframe`, `do_syscall_64`, `__x64_sys_*` |
| HardIRQ | red | `asm_common_interrupt`, `asm_sysvec_*`, `__handle_irq_event_percpu`, NMI entry |
| SoftIRQ | orange | `handle_softirqs`, `__do_softirq`, handlers such as `net_rx_action` |
| Other kernel | purple | kernel threads (`kthread`, `worker_thread`), the idle path, page faults from user space, threaded IRQs |
| Unknown | gray | no, conflicting or incomplete evidence |

A context carries into descendants until a stronger boundary appears, so a
HardIRQ inside a syscall, or SoftIRQ processing on interrupt exit, gets its own
label. Every label names the rule that set it, and an aggregate that combines
contexts shows a "Mixed" weight breakdown. The rules target x86-64 and live in
the `RULES` table in `lightflame.html`.

### Self by offset

A flame graph shows how much time a function spent in itself, but not where.
With `perf script` input, a function's details show the offsets its samples
landed at, such as `net_devmem_put_net_iov+0x1f`, as a bar per offset across
the function's bytes and a table sorted by weight.

- **Whole function** adds up every path that ends in the function; **This
  path** keeps only the selected occurrence. The Aggregate view shows the whole
  function.
- An offset is the sampled instruction pointer, so the costly instruction is
  usually the one just before it (skid).
- Inlined functions, when perf had debug info, appear as their own frames, with
  offsets counted from the function they were inlined into.

For source lines, LightFlame writes a `scripts/faddr2line` command for the
sampled offsets. Run it in the kernel build tree of the exact build that was
profiled and paste the output back. The panel then lists the function's hot
lines, adding up offsets on the same line, and shows each offset's inline chain
(for example `devmem.c:354` via `refcount.h:394`), with kernel paths linked to
Bootlin. Source lines from `perf script -F +srcline` are shown too (innermost
line only).

![Self by offset for net_devmem_put_net_iov in the test fixture, with source lines from faddr2line applied](docs/images/self-by-offset.png)

### Linux source

**Open in Bootlin** opens the selected symbol at
`https://elixir.bootlin.com/linux/{version}/ident/{symbol}` in a new tab.
Choose or type the version (`latest`, `v6.6`, `v6.10-rc3`, …) in the header; it
is remembered. Annotations, offsets and compiler suffixes are removed for the
lookup, so `net_rx_action.isra.0_[k]` looks up `net_rx_action`, and you can
edit the symbol by hand.

## Input formats

| Input | Call tree | Self by offset |
|---|---|---|
| `perf script` output | complete | yes |
| Folded stacks | complete | no |
| FlameGraph SVG | rebuilt from the drawing | no |

### `perf script` output

LightFlame builds the call tree the way `stackcollapse-perf.pl --kernel` folds
it, so the flame graph matches the folded file. Two differences are deliberate:
frames from kernel modules (`.ko`) are annotated `_[k]` too, and `[vdso]` /
`[vsyscall]` frames, which run in user mode, are not.

- Only the first event in the file is used; others are skipped and reported.
- Recordings without `-g` open too, with each sample directly under its process
  name.
- An 83 MB file with 45,000 samples opens in about 1.7 s.

### Folded stacks

Fold with `stackcollapse-perf.pl --kernel`: the `_[k]` annotations it keeps
make context classification more accurate.

### FlameGraph SVG

SVGs made by `flamegraph.pl`, including icicle layouts, open as they are.
LightFlame rebuilds the call tree from the position of each frame, which loses
some of the profile:

- Frames narrower than the generator's minimum width are missing. The weight
  they held stays in the parent, shown as **Self / unresolved**.
- `_[k]` annotations are stripped.

Frames that could not be placed cleanly are reported under **Import notes**.
The original SVG colors are kept in standard color mode.

## Limitations

- Context rules are name based and x86-64 only.
- Live capture, binary `perf.data`, differential profiles and time-series views
  are out of scope.

The full list is in [docs/TESTING.md](docs/TESTING.md#known-limitations).

## Development

Please use a coding agent for further development. To run the tests, see
[docs/TESTING.md](docs/TESTING.md#running-the-tests).

## License

[MIT](LICENSE)
