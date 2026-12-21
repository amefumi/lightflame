# samples/

Real Linux `perf` profiles used as examples and for functional testing:
FlameGraph `.svg` files written by `flamegraph.pl` and `.folded` files from
`stackcollapse-perf.pl`. Files from the same capture share a stem
(`run.svg`, `run.folded`); `*.kernel.folded` is the same capture folded with
`stackcollapse-perf.pl --kernel`, so it keeps `_[k]` annotations.

[`index.json`](index.json) lists the files with a short description. When
LightFlame is served over http(s) (for example on GitHub Pages), the **Example**
button loads one of them at random. Opened from disk, it uses the small
built-in example instead, because browsers do not let a local page read other
local files.

`node tests/run.js` checks every file listed here against independent
expectations from `tests/oracle.py`, and checks that `index.json` matches the
directory. To add a sample, copy the file here unchanged and add an entry to
`index.json`.

The SVGs embed the interactive script that `flamegraph.pl` writes into every
flame graph; that script is part of Brendan Gregg's
[FlameGraph](https://github.com/brendangregg/FlameGraph) (CDDL-1.0), not of
LightFlame. LightFlame never runs it.
