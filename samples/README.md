# samples/

Put real profiles here for functional testing: FlameGraph `.svg` files from
`flamegraph.pl` and/or `.folded` files from `stackcollapse-perf.pl`. Paired
files from the same capture should share a stem (`run.svg` and `run.folded`),
and a `--kernel` annotated copy of a folded file can be named `run.kernel.folded`.

Everything in this directory except this README is ignored by git. Real
profiles reveal host names, process names, kernel builds and private symbols,
so they stay out of the repository. The viewer never reads this directory; the
test runner enumerates it (`node tests/run.js`) and derives expectations for each
file with `tests/oracle.py`.

Keep the originals unchanged.
