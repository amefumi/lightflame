#!/usr/bin/env python3
"""Independent expectations for real profiles in samples/.

Derives totals, frame counts, search paths, coverage and immediate callers /
callees for one representative symbol per file, straight from the folded lines
or from the SVG titles and geometry. It shares no code with lightflame.html:
SVG ancestry is rebuilt here by midpoint containment, the viewer uses interval
containment with a rounding tolerance.

Usage: python3 tests/oracle.py samples/ > expectations.json
"""
import collections
import json
import pathlib
import re
import sys
import xml.etree.ElementTree as ET

# Representative symbols, in order of preference, with the context every
# occurrence must have (None: not checked).
PREFERRED = [
    ("net_rx_action", "softirq"),
    ("do_syscall_64", "syscall"),
    ("handle_softirqs", "softirq"),
    ("asm_common_interrupt", "hardirq"),
    ("tcp_recvmsg", None),
]
SVG_NS = "{http://www.w3.org/2000/svg}"
TITLE_RE = re.compile(r"^(.*) \(([0-9][0-9,]*) [^()]*?, ([0-9.]+)%\)$", re.S)
SUFFIX_RE = re.compile(r"(\.(isra|constprop|part|cold|llvm|lto_priv|clone)(\.[0-9]+)?)+$")


def folded_weights(path):
    weights = collections.Counter()
    total = 0
    records = 0
    with open(path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.rstrip("\r\n")
            if not line.strip():
                continue
            stack, _, w = line.rpartition(" ")
            w = int(w)
            frames = tuple(stack.split(";"))
            total += w
            records += 1
            for i in range(1, len(frames) + 1):
                weights[frames[:i]] += w
    return {"total": total, "records": records, "weights": weights, "ambiguous": 0, "frames": len(weights)}


def svg_weights(path):
    tree = ET.parse(path)
    frames = []
    for g in tree.iter():
        title = g.find(SVG_NS + "title")
        rect = g.find(SVG_NS + "rect")
        if title is None or rect is None or title.text is None:
            continue
        m = TITLE_RE.match(title.text.strip())
        if not m:
            continue
        frames.append({
            "name": m.group(1),
            "count": int(m.group(2).replace(",", "")),
            "root": m.group(1) == "all" and m.group(3) == "100",
            "x": float(rect.get("x")),
            "y": float(rect.get("y")),
            "w": float(rect.get("width")),
        })
    root = max((f for f in frames if f["root"]), key=lambda f: f["w"])
    ys = sorted({f["y"] for f in frames}, reverse=root["y"] >= max(f["y"] for f in frames))
    depth_of = {y: i for i, y in enumerate(ys)}
    rows = collections.defaultdict(list)
    for f in frames:
        f["depth"] = depth_of[f["y"]]
        rows[f["depth"]].append(f)
    root["path"] = ()
    ambiguous = 0
    for d in range(1, len(ys)):
        parents = [p for p in rows[d - 1] if "path" in p]
        for c in rows[d]:
            mid = c["x"] + c["w"] / 2
            hits = [p for p in parents if p["x"] - 1e-9 <= mid <= p["x"] + p["w"] + 1e-9]
            if len(hits) > 1:
                ambiguous += 1
            if hits:
                c["path"] = hits[-1]["path"] + (c["name"],)
    weights = collections.Counter()
    for f in frames:
        if f is not root and "path" in f:
            weights[f["path"]] += f["count"]
    return {"total": root["count"], "records": None, "weights": weights, "ambiguous": ambiguous, "frames": len(frames) - 1}


def pick_symbol(weights):
    names = {p[-1] for p in weights}
    for sym, ctx in PREFERRED:
        for cand in (sym, sym + "_[k]"):
            if cand in names:
                return cand, ctx
    depth2 = collections.Counter()
    for p, w in weights.items():
        if len(p) == 2:
            depth2[p[-1]] += w
    return depth2.most_common(1)[0][0], None


def bootlin_url(symbol, version="v6.6"):
    s = re.sub(r"_\[[kwij]\]$", "", symbol)
    s = SUFFIX_RE.sub("", s)
    if not re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", s):
        return None
    return "https://elixir.bootlin.com/linux/%s/ident/%s" % (version, s)


def expectations(path):
    kind = "svg" if path.suffix.lower() == ".svg" else "folded"
    data = svg_weights(path) if kind == "svg" else folded_weights(path)
    weights = data["weights"]
    symbol, ctx = pick_symbol(weights)
    occ = sorted((p for p in weights if p[-1] == symbol), key=lambda p: (-weights[p], len(p), p))
    outer = [p for p in occ if symbol not in p[:-1]]
    children = collections.defaultdict(list)
    for p in weights:
        if len(p) > 1:
            children[p[:-1]].append(p)
    callers = collections.Counter()
    callees = collections.Counter()
    for p in outer:
        if len(p) >= 2:
            callers[p[-2]] += weights[p]
        for c in children.get(p, []):
            callees[c[-1]] += weights[c]
    order = lambda cnt: [[n, w] for n, w in sorted(cnt.items(), key=lambda kv: (-kv[1], kv[0]))]
    return {
        "file": path.name,
        "format": kind,
        "bytes": path.stat().st_size,
        "total": data["total"],
        "records": data["records"],
        "frames": data["frames"],
        "distinctPaths": len(weights),
        "oracleAmbiguous": data["ambiguous"],
        "symbol": symbol,
        "expectedContext": ctx,
        "paths": len(occ),
        "outermost": len(outer),
        "top": [[";".join(p), weights[p]] for p in occ[:3]],
        "coverage": sum(weights[p] for p in outer),
        "callers": order(callers)[:5],
        "callees": order(callees)[:5],
        "bootlin": bootlin_url(symbol),
    }


def main():
    root = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "samples")
    out = []
    for path in sorted(root.iterdir()):
        if path.suffix.lower() in (".svg", ".folded"):
            out.append(expectations(path))
    json.dump(out, sys.stdout, indent=1)


if __name__ == "__main__":
    main()
