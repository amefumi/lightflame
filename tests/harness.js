/* Minimal test harness shared by the Node and browser runs. SPDX-License-Identifier: MIT */
(function (g) {
  'use strict';
  const tests = [];
  class AssertionError extends Error {}
  class Skip extends Error {}
  const show = (v) => {
    try {
      return JSON.stringify(v);
    } catch (e) {
      return String(v);
    }
  };
  const prefix = (msg) => (msg ? msg + ': ' : '');
  const assert = {
    ok(v, msg) {
      if (!v) throw new AssertionError(prefix(msg) + 'expected a truthy value, got ' + show(v));
    },
    equal(a, b, msg) {
      if (a !== b) throw new AssertionError(prefix(msg) + 'expected ' + show(b) + ', got ' + show(a));
    },
    deepEqual(a, b, msg) {
      const ja = show(a);
      const jb = show(b);
      if (ja !== jb) throw new AssertionError(prefix(msg) + 'expected ' + jb + ', got ' + ja);
    },
    match(s, re, msg) {
      if (!re.test(String(s))) throw new AssertionError(prefix(msg) + show(s) + ' does not match ' + re);
    },
    throws(fn, re, msg) {
      try {
        fn();
      } catch (e) {
        if (re && !re.test(e.message)) throw new AssertionError(prefix(msg) + 'error ' + show(e.message) + ' does not match ' + re);
        return e;
      }
      throw new AssertionError(prefix(msg) + 'expected an exception');
    },
  };
  function test(name, fn) {
    tests.push({ name, fn });
  }
  function skip(reason) {
    throw new Skip(reason);
  }
  async function run(filter) {
    const out = [];
    for (const t of tests) {
      if (filter && !filter(t.name)) continue;
      try {
        await t.fn();
        out.push({ name: t.name, status: 'pass' });
      } catch (e) {
        if (e instanceof Skip) out.push({ name: t.name, status: 'skip', reason: e.message });
        else out.push({ name: t.name, status: 'fail', error: e.message, stack: String(e.stack || '').split('\n').slice(0, 4).join('\n') });
      }
    }
    return out;
  }
  g.LFTest = { test, assert, skip, run };
})(typeof window !== 'undefined' ? window : globalThis);
