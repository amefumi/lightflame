#!/usr/bin/env python3
"""Independent self-by-offset expectations for perf script output.

For every sample of the first event in the file, takes the leaf frame (the
first frame line after the sample header, or the frame on the header line of a
sample recorded without -g) and sums the sample period per
(symbol, DSO, offset); a C++ argument list is cut, as perf flame graphs do
("f(int)" counts as "f"). When the leaf is an inlined function ("(inlined)"), its
offset counts from the function it was inlined into: the first real frame at
the same address; without one the sample is not counted. Only symbols that are plain C identifiers (kernel and C
code, including .isra/.constprop clones) are counted, so no name tidying is
needed. It shares no code with lightflame.html.

Usage: python3 tests/perfscript_oracle.py out.perf > offsets.json
Output: {"total": <weight of counted leaves>, "offsets": [[symbol, dso, offset, weight], ...]}
"""
import collections
import json
import re
import sys

HEADER = re.compile(r"^(\S.+?)\s+(\d+)/*(\d+)*\s+")
EVENT = re.compile(r":\s*(\d+)*\s+(\S+):\s*$")
FRAME = re.compile(r"^\s+([0-9a-f]+)\s+(.+) \((.*)\)\s*$")
FLAT = re.compile(r":\s*(\d+)*\s+(\S+):\s+[0-9a-f]+\s+(.+) \((.*)\)\s*$")
SYMOFF = re.compile(r"^([A-Za-z_][\w.]*)(?:\(.*)?\+0x([0-9a-f]+)$")


def histogram(path):
    hist = collections.Counter()
    first_event = None
    in_sample = keep = leaf_seen = False
    period = 1
    inlined_pc = None
    with open(path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.rstrip("\r\n")
            if not line.strip():
                in_sample = False
                continue
            if line.startswith("#"):
                continue
            if not in_sample:
                if not HEADER.match(line.lstrip()):
                    continue
                flat = FLAT.search(line)
                if flat:  # one-line sample: no call chain, no blank line after it
                    if first_event is None:
                        first_event = flat.group(2)
                    so = SYMOFF.match(flat.group(3))
                    if flat.group(2) == first_event and so and int(so.group(2), 16) <= 0xFFFFFFFF:
                        w = int(flat.group(1)) if flat.group(1) and int(flat.group(1)) else 1
                        hist[(so.group(1), flat.group(4), int(so.group(2), 16))] += w
                    continue
                in_sample, keep, leaf_seen, period, inlined_pc = True, True, False, 1, None
                ev = EVENT.search(line)
                if ev:
                    if first_event is None:
                        first_event = ev.group(2)
                    elif ev.group(2) != first_event:
                        keep = False
                    if ev.group(1) and int(ev.group(1)):
                        period = int(ev.group(1))
                continue
            if not keep or leaf_seen:
                continue
            fr = FRAME.match(line)
            if not fr:
                continue  # a source line (perf script -F +srcline)
            pc, func, dso = fr.groups()
            if dso == "inlined":
                if inlined_pc is None:
                    inlined_pc = pc
                continue
            leaf_seen = True
            if inlined_pc is not None and pc != inlined_pc:
                continue
            so = SYMOFF.match(func)
            if so and int(so.group(2), 16) <= 0xFFFFFFFF:
                hist[(so.group(1), dso, int(so.group(2), 16))] += period
    return hist


def main():
    hist = histogram(sys.argv[1])
    json.dump({"total": sum(hist.values()), "offsets": sorted([s, d, o, w] for (s, d, o), w in hist.items())}, sys.stdout)


if __name__ == "__main__":
    main()
