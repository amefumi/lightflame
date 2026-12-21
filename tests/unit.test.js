/* Unit tests for the LightFlame core. Run by tests/run.js in Node and in browsers.
 * Fixtures arrive as globalThis.LF_FIXTURES = {name: text}.
 * SPDX-License-Identifier: MIT
 */
(function (g) {
  'use strict';
  const LF = g.LightFlame;
  const { test, assert, skip } = g.LFTest;
  const FX = g.LF_FIXTURES || {};
  const fx = (name) => {
    if (!(name in FX)) throw new Error('missing fixture ' + name);
    return FX[name];
  };
  const hasDom = typeof g.DOMParser !== 'undefined';
  const env = () => ({ domParser: hasDom ? new g.DOMParser() : null });
  const load = (name) => LF.importText(name, fx(name), env());
  const svg = (name) => {
    if (!hasDom) skip('needs DOMParser (browser only)');
    return load(name);
  };
  const pathStr = (n) => LF.pathOf(n).map((x) => x.name).join(';');
  const node = (p, path) => {
    const want = path.join(';');
    const hit = p.nodes.find((n) => n.depth > 0 && pathStr(n) === want);
    if (!hit) throw new Error('no node at path ' + want);
    return hit;
  };
  const ctx = (p, path) => node(p, path).c.ctx;

  /* ---------------- Folded parsing ---------------- */

  test('folded: totals, duplicate stacks summed, root-to-leaf order', () => {
    const p = LF.importText('d.folded', 'a;b;c 5\na;b;c 7\na;d 3\n');
    assert.equal(p.total, 15);
    assert.equal(node(p, ['a', 'b', 'c']).total, 12);
    assert.equal(node(p, ['a', 'b', 'c']).self, 12);
    assert.equal(node(p, ['a']).total, 15);
    assert.ok(p.warnings.some((w) => /duplicate/.test(w.message)), 'duplicate stacks are reported');
  });

  test('folded: weight is parsed from the end so symbols may contain spaces', () => {
    const p = LF.importText('s.folded', 'proc;operator new(unsigned long);do work 9\n');
    assert.equal(p.total, 9);
    assert.ok(p.symbolIndex.has('do work'));
    assert.ok(p.symbolIndex.has('operator new(unsigned long)'));
  });

  test('folded: _[k] annotations are preserved in symbol names', () => {
    const p = load('kernel-annotated.folded');
    assert.ok(p.hasKernelAnnotations);
    assert.ok(p.symbolIndex.has('net_rx_action.isra.0_[k]'));
    assert.ok(!p.symbolIndex.has('net_rx_action'), 'compiler variant is not merged or renamed');
  });

  test('folded: CRLF line endings and BOM are accepted', () => {
    const p = LF.importText('w.folded', '\ufeffa;b 2\r\na;c 3\r\n');
    assert.equal(p.total, 5);
    assert.ok(p.symbolIndex.has('b') && p.symbolIndex.has('c'));
  });

  test('folded: invalid lines are reported by line number, valid lines kept', () => {
    const p = load('partial-invalid.folded');
    assert.equal(p.total, 15);
    const w = p.warnings.find((x) => /invalid line/.test(x.message));
    assert.ok(w, 'warning present');
    const d = w.details.join('\n');
    for (const ln of [2, 3, 4, 5, 6]) assert.match(d, new RegExp('line ' + ln + ':'), 'line ' + ln);
    assert.match(d, /line 3: weight is 0/);
    assert.match(d, /line 4: weight "1\.5" is not a positive integer/);
    assert.match(d, /line 6: empty frame name at position 2/);
    assert.ok(p.symbolIndex.has('also good'));
  });

  test('folded: a file with no valid lines is an error naming the lines', () => {
    const e = assert.throws(() => load('invalid.folded'), /No valid folded stack lines/);
    assert.match(e.details.join('\n'), /line 1: missing weight/);
    assert.match(e.details.join('\n'), /line 3: weight is 0/);
  });

  test('import: empty, whitespace-only, binary, gzip, perf.data and JSON are rejected', () => {
    assert.throws(() => LF.importText('e.folded', ''), /empty/);
    assert.throws(() => LF.importText('e.folded', '\n  \n'), /whitespace/);
    assert.throws(() => LF.importBytes('e.folded', new Uint8Array(0)), /empty/);
    assert.throws(() => LF.importBytes('x.gz', new Uint8Array([0x1f, 0x8b, 8, 0])), /gzip/);
    const pd = assert.throws(() => LF.importBytes('perf.data', new TextEncoder().encode('PERFILE2\u0000\u0000')), /perf\.data/);
    assert.match(pd.hint, /perf script -i perf\.data > out\.perf/);
    assert.throws(() => LF.importBytes('b.bin', new Uint8Array([65, 0, 66, 10])), /binary/);
    assert.throws(() => LF.importText('p.json', '{"shared": {}}'), /JSON/);
    assert.throws(() => LF.importText('d.folded', 'a;b 1 2\na;c 3 4\n'), /differential/);
  });

  /* ---------------- perf script input ---------------- */

  const SCRIPT_MIN = 'app 123 [000] 1.0: 1 cycles:\n\tffffffff81000000 do_syscall_64+0x1 ([kernel.kallsyms])\n\t7f0000001000 main+0x2 (/usr/bin/app)\n\n';
  const SOFTIRQ_DEVMEM = [
    'swapper', 'common_startup_64_[k]', 'start_secondary_[k]', 'cpu_startup_entry_[k]', 'do_idle_[k]', 'call_cpuidle_[k]', 'cpuidle_enter_[k]',
    'cpuidle_enter_state_[k]', 'asm_common_interrupt_[k]', 'common_interrupt_[k]', 'irq_exit_rcu_[k]', '__irq_exit_rcu_[k]', 'handle_softirqs_[k]',
    'net_rx_action_[k]', '__napi_poll_[k]', 'mlx5e_napi_poll_[k]', 'mlx5e_poll_rx_cq_[k]', 'mlx5e_handle_rx_cqe_mpwrq_shampo_[k]', 'napi_pp_put_page_[k]',
    'page_pool_put_unrefed_netmem_[k]', 'net_devmem_put_net_iov_[k]',
  ];
  const SYSCALL_DEVMEM = [
    'app', '[unknown]', 'entry_SYSCALL_64_after_hwframe_[k]', 'do_syscall_64_[k]', '__x64_sys_recvmsg_[k]', '__sys_recvmsg_[k]', 'tcp_recvmsg_[k]',
    'tcp_recvmsg_locked_[k]', 'skb_release_data_[k]', 'net_devmem_put_net_iov_[k]',
  ];
  const LIBC_PATH = '/usr/lib/x86_64-linux-gnu/libc.so.6';
  const offs = (g) => g.offsets.map((o) => ['0x' + o.off.toString(16), o.w]);

  test('perf script: detected by content and read as a call tree, not refused', () => {
    const p = LF.importText('s.txt', SCRIPT_MIN.repeat(3));
    assert.equal(p.format, 'perf-script');
    assert.equal(p.total, 3);
    assert.equal(node(p, ['app', 'main', 'do_syscall_64_[k]']).self, 3, 'root first, the leaf frame is the first line');
    assert.equal(LF.importText('f.folded', 'a;b 1\n').format, 'folded', 'folded stays folded');
    assert.throws(() => LF.parseFolded(SCRIPT_MIN.repeat(3), 's.folded'), /perf script/, 'the folded parser alone still refuses it');
    assert.throws(() => LF.importText('s.perf', '\tffffffff81000000 a+0x1 ([kernel.kallsyms])\n\tffffffff81000010 b+0x2 ([kernel.kallsyms])\n\tffffffff81000020 c+0x3 ([kernel.kallsyms])\n\tffffffff81000030 d+0x4 ([kernel.kallsyms])\n'), /No perf script samples/);
  });

  test('perf script: the tree is what stackcollapse-perf.pl --kernel folds, plus module annotations', () => {
    const p = load('perf-script.perf');
    assert.equal(p.format, 'perf-script');
    assert.equal(p.stats.samples, 19);
    assert.equal(p.total, 1432, 'periods are the weights');
    assert.equal(p.countName, 'cycles:P');
    assert.ok(p.warnings.some((w) => /Only cycles:P samples are shown/.test(w.message) && w.details[0] === 'instructions:P: 1 sample(s)'), 'other events skipped');
    assert.equal(node(p, SOFTIRQ_DEVMEM).total, 850);
    assert.equal(node(p, SOFTIRQ_DEVMEM).self, 850);
    assert.equal(node(p, SYSCALL_DEVMEM).self, 150);
    assert.ok(p.symbolIndex.has('mlx5e_napi_poll_[k]'), '.ko frames are kernel frames');
    const vdso = ['app', '_start', '__libc_start_main_impl', '__libc_start_call_main', 'main', '__vdso_clock_gettime'];
    assert.equal(node(p, vdso).total, 40, '[vdso] frames are not annotated _[k]');
    assert.equal(node(p, ['V8_WorkerThread', 'start_thread', 'v8::internal::Heap::Scavenge']).total, 25, 'comm spaces and C++ arguments tidied');
    assert.equal(node(p, SOFTIRQ_DEVMEM.slice(0, 16).concat(['[[kernel.kallsyms]]_[k]'])).self, 5, '[unknown] named after its module');
    assert.equal(ctx(p, SOFTIRQ_DEVMEM), 'softirq');
    assert.equal(ctx(p, SYSCALL_DEVMEM), 'syscall');
    assert.equal(ctx(p, vdso.slice(0, 5)), 'user');
    assert.equal(p.stats.noOffsetWeight, 5 + 2, '[unknown] leaf and the implausible offset');
    for (const n of p.nodes) {
      let sum = 0;
      if (n.hot) for (const e of n.hot.values()) sum += e.none + Array.from(e.w.values()).reduce((a, b) => a + b, 0);
      assert.equal(sum, n.self, 'offsets account for all self weight of ' + n.name);
    }
  });

  test('perf script: self by offset for a whole function and for one path', () => {
    const p = load('perf-script.perf');
    const f = LF.functionHotspots(p, 'net_devmem_put_net_iov_[k]');
    assert.equal(f.self, 1000);
    assert.equal(f.occurrences, 2);
    assert.equal(f.groups.length, 1);
    const g = f.groups[0];
    assert.deepEqual([g.dso, g.kernel, g.functions, g.none, g.maxOff], ['[kernel.kallsyms]', true, 1, 0, 0x24]);
    assert.deepEqual(offs(g), [['0x1f', 790], ['0x0', 80], ['0xe', 64], ['0x24', 42], ['0x12', 24]]);
    assert.deepEqual(offs(LF.hotspots(p, [node(p, SOFTIRQ_DEVMEM)]).groups[0]), [['0x1f', 690], ['0x0', 60], ['0xe', 50], ['0x24', 30], ['0x12', 20]]);
    const mod = LF.functionHotspots(p, 'mlx5e_poll_rx_cq_[k]').groups[0];
    assert.deepEqual([mod.kernel, offs(mod)], [true, [['0x13f', 50]]]);
    assert.match(mod.dso, /mlx5_core\.ko$/);
    const dup = LF.functionHotspots(p, 'cleanup_[k]').groups[0];
    assert.equal(dup.functions, 2, 'two kernel functions named cleanup');
    const unk = LF.functionHotspots(p, '[[kernel.kallsyms]]_[k]').groups[0];
    assert.deepEqual([unk.none, unk.offsets.length], [5, 0]);
    assert.equal(LF.functionHotspots(p, 'cpu_startup_entry_[k]').groups[0].none, 2, 'implausible offset counts as none');
    assert.equal(LF.functionHotspots(p, 'net_rx_action_[k]').self, 0, 'no samples end there');
    assert.equal(LF.functionHotspots(load('example.folded'), 'free').groups.length, 0, 'folded input has no offsets');
  });

  test('perf script: faddr2line command, parsed output and hot lines', () => {
    const p = load('perf-script.perf');
    const g = LF.functionHotspots(p, 'net_devmem_put_net_iov_[k]').groups[0];
    const cmd = LF.offsets.faddr2lineCommand('net_devmem_put_net_iov_[k]', g);
    assert.equal(cmd.command, './scripts/faddr2line vmlinux net_devmem_put_net_iov+0x1f net_devmem_put_net_iov+0x0 net_devmem_put_net_iov+0xe net_devmem_put_net_iov+0x24 net_devmem_put_net_iov+0x12');
    assert.deepEqual([cmd.count, cmd.covered, cmd.omitted], [5, 1000, 0]);
    const parsed = LF.offsets.parseFaddr2line(fx('faddr2line-devmem.txt'));
    assert.equal(parsed.entries.length, 5);
    assert.deepEqual(parsed.entries[0].chain.map((c) => c.fn), ['__refcount_sub_and_test', '__refcount_dec_and_test', 'refcount_dec_and_test', 'net_devmem_dmabuf_binding_put', 'net_devmem_put_net_iov']);
    const res = LF.offsets.resolveLines(g, 'net_devmem_put_net_iov_[k]', parsed);
    assert.deepEqual([res.size, res.resolved, res.unresolved, res.beyond.length, res.duplicates], [0x90, 1000, 0, 0, 0]);
    assert.deepEqual(res.lines.map((L) => [L.file, L.line, L.w, L.offsets.length]), [['net/core/devmem.c', 354, 920, 4], ['net/core/devmem.c', 353, 80, 1]]);
    assert.deepEqual(Array.from(res.lines[0].via).sort(), ['__refcount_sub_and_test', 'arch_atomic_fetch_add', 'net_devmem_iov_binding']);
    // A different build: the function is shorter there, so a sampled offset lies past its end.
    const other = LF.offsets.resolveLines(g, 'net_devmem_put_net_iov_[k]', LF.offsets.parseFaddr2line(fx('faddr2line-devmem.txt').replace(/\/0x90:/g, '/0x20:')));
    assert.deepEqual(other.beyond, [0x24]);
    // Output missing one offset, and output for another function.
    const partial = LF.offsets.resolveLines(g, 'net_devmem_put_net_iov_[k]', LF.offsets.parseFaddr2line(fx('faddr2line-devmem.txt').split('\n\n').filter((s) => !s.includes('+0x24/')).join('\n\n')));
    assert.equal(partial.unresolved, 42);
    const wrong = LF.offsets.resolveLines(g, 'net_devmem_put_net_iov_[k]', LF.offsets.parseFaddr2line('tcp_ack+0x10/0x200:\ntcp_ack at net/ipv4/tcp_input.c:3900\n'));
    assert.deepEqual([wrong.resolved, wrong.otherSymbols], [0, ['tcp_ack']]);
    const msgs = LF.offsets.parseFaddr2line('skipping foo address at 0x10 due to size mismatch (0x20 != 0x30)\nno match for foo+0x10\nfoo+0x4/0x20:\nfoo at /src/a.c:7 (discriminator 2)\n');
    assert.deepEqual([msgs.messages.length, msgs.entries[0].chain[0].file, msgs.entries[0].chain[0].line], [2, '/src/a.c', 7]);
  });

  test('perf script: samples in inlined code count from the function they were inlined into', () => {
    // perf with debug info prints inlined functions as frames at the same address.
    const text =
      'server 7 [001] 1.0:  300 cycles:P: \n' +
      '\tffffffff81001f1f __refcount_sub_and_test+0x1f (inlined)\n' +
      '\tffffffff81001f1f net_devmem_dmabuf_binding_put+0x1f (inlined)\n' +
      '\tffffffff81001f1f net_devmem_put_net_iov+0x1f ([kernel.kallsyms])\n' +
      '\tffffffff81002010 page_pool_put_unrefed_netmem+0x10 ([kernel.kallsyms])\n\n' +
      'server 7 [001] 1.1:  100 cycles:P: \n' +
      '\tffffffff81001f00 net_devmem_put_net_iov+0x0 ([kernel.kallsyms])\n' +
      '\tffffffff81002010 page_pool_put_unrefed_netmem+0x10 ([kernel.kallsyms])\n\n' +
      // The inlined frame's own function is missing: its offset has no known base.
      'server 7 [001] 1.2:   50 cycles:P: \n' +
      '\t    55a99f761051 ____kpm_trace+0x61 (inlined)\n' +
      '\t    55a99f7612a8 ep_handle_send+0x1b8 (/opt/kperf/server)\n\n';
    const p = LF.importText('inl.perf', text);
    const leaf = ['server', 'page_pool_put_unrefed_netmem_[k]', 'net_devmem_put_net_iov_[k]', 'net_devmem_dmabuf_binding_put', '__refcount_sub_and_test'];
    assert.equal(node(p, leaf).self, 300, 'inlined frames stay in the tree, as stackcollapse-perf.pl keeps them');
    const g = LF.functionHotspots(p, '__refcount_sub_and_test').groups[0];
    assert.deepEqual([g.dso, g.sym, g.inlined, offs(g)], ['[kernel.kallsyms]', 'net_devmem_put_net_iov', true, [['0x1f', 300]]]);
    assert.equal(LF.offsets.faddr2lineCommand('__refcount_sub_and_test', g).command, './scripts/faddr2line vmlinux net_devmem_put_net_iov+0x1f', 'the command names the containing function');
    const res = LF.offsets.resolveLines(g, '__refcount_sub_and_test', LF.offsets.parseFaddr2line(fx('faddr2line-devmem.txt')));
    assert.deepEqual(res.lines.map((L) => [L.file, L.line, L.w]), [['net/core/devmem.c', 354, 300]]);
    const own = LF.functionHotspots(p, 'net_devmem_put_net_iov_[k]').groups[0];
    assert.deepEqual([own.sym, own.inlined, offs(own)], ['net_devmem_put_net_iov', false, [['0x0', 100]]]);
    const lost = LF.functionHotspots(p, '____kpm_trace').groups[0];
    assert.deepEqual([lost.none, lost.offsets.length], [50, 0]);
  });

  test('perf script: object files for faddr2line by DSO', () => {
    const of = LF.offsets.objectFileFor;
    assert.equal(of('[kernel.kallsyms]').obj, 'vmlinux');
    assert.equal(of('/lib/modules/6.18.20/kernel/drivers/net/ethernet/mellanox/mlx5/core/mlx5_core.ko').obj, 'drivers/net/ethernet/mellanox/mlx5/core/mlx5_core.ko');
    assert.equal(of('/lib/modules/6.8.0-31-generic/kernel/net/sched/sch_fq_codel.ko.zst').obj, 'net/sched/sch_fq_codel.ko');
    assert.equal(of('[nf_conntrack_ipv4]').obj, 'nf_conntrack_ipv4.ko');
    assert.deepEqual([of('/usr/bin/app').obj, of('/usr/bin/app').kernel], ['/usr/bin/app', false]);
    assert.equal(of('[vdso]'), null);
    assert.equal(of('[unknown]'), null);
    assert.equal(LF.offsets.shellQuote("/tmp/my app/it's"), "'/tmp/my app/it'\\''s'");
    assert.ok(LF.isKernelDso('/boot/vmlinux') && LF.isKernelDso('[kernel.kallsyms]') && !LF.isKernelDso('[vdso]') && !LF.isKernelDso(LIBC_PATH));
  });
  test('perf script: one-line samples without -g, source lines, CRLF', () => {
    // perf script of a recording without -g: right-aligned comm, no blank lines.
    const flat =
      '             hot 1705623 747754.011216:          1 cycles:u:      7ffa17bf2290 _start+0x0 (/usr/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2)\n' +
      '             hot 1705623 747754.011257:          8 cycles:u:      7ffa17bf3030 _dl_start+0x0 (/usr/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2)\n' +
      '             hot 1705623 747754.011261:        426 cycles:u:      55d0c2401227 spin+0x27 (/tmp/hot)\n' +
      'a-very-long-comm 1705624 747754.011262:         74 cycles:u:      55d0c2401227 spin+0x2c (/tmp/hot)\n';
    const p = LF.importText('nocg.perf', flat);
    assert.equal(p.format, 'perf-script');
    assert.equal(p.total, 509);
    assert.equal(node(p, ['hot', 'spin']).self, 426);
    assert.deepEqual(offs(LF.functionHotspots(p, 'spin').groups[0]), [['0x27', 426], ['0x2c', 74]]);
    assert.ok(p.warnings.some((w) => /no call chain/.test(w.message)));
    // perf script -F +srcline: a source line under each frame.
    const src =
      'hot 1698230 747527.721235:    2000 cycles:u: \n\t    559f27d97207 spin+0x27 (/tmp/hot)\n  hot.c:3\n\t    559f27d970a0 main+0x20 (/tmp/hot)\n  hot.c:21\n\n' +
      'hot 1698230 747527.721236:    1000 cycles:u: \n\t    559f27d97216 spin+0x36 (/tmp/hot)\n  hot.c:6\n\t    559f27d970a0 main+0x20 (/tmp/hot)\n  hot.c:21\n\n' +
      'hot 1698230 747527.721237:     500 cycles:u: \n\t    559f27d97210 spin+0x30 (/tmp/hot)\n  :0\n\t    559f27d970a0 main+0x20 (/tmp/hot)\n  hot.c:21\n\n';
    for (const text of [src, src.replace(/\n/g, '\r\n')]) {
      const q = LF.importText('src.perf', text);
      assert.equal(q.total, 3500);
      assert.equal(q.warnings.filter((w) => w.level !== 'info').length, 0, 'source lines are not reported as unrecognized');
      const g = LF.functionHotspots(q, 'spin').groups[0];
      assert.deepEqual([g.src.get(0x27), g.src.get(0x36), g.src.has(0x30)], ['hot.c:3', 'hot.c:6', false]);
      assert.deepEqual(LF.offsets.srclineSummary(g).lines.map((L) => [L.file, L.line, L.w]), [['hot.c', 3, 2000], ['hot.c', 6, 1000]]);
      assert.equal(LF.functionHotspots(q, 'main').self, 0, 'caller lines do not attach to the leaf');
    }
  });

  test('Bootlin: source links for kernel-relative paths only', () => {
    const u = LF.bootlin.sourceUrl;
    assert.equal(u('v6.6', 'net/core/devmem.c', 354), 'https://elixir.bootlin.com/linux/v6.6/source/net/core/devmem.c#L354');
    assert.equal(u('latest', './arch/x86/include/asm/atomic.h', 93), 'https://elixir.bootlin.com/linux/latest/source/arch/x86/include/asm/atomic.h#L93');
    assert.equal(u('v6.6', 'include/linux/c++fix.h', 0), 'https://elixir.bootlin.com/linux/v6.6/source/include/linux/c%2B%2Bfix.h');
    assert.equal(u('v6.6', '/home/me/linux/net/core/dev.c', 1), null, 'absolute paths are not guessed');
    assert.equal(u('v6.6', 'net/../../etc/passwd', 1), null);
    assert.equal(u('6.6', 'net/core/dev.c', 1), null);
    assert.equal(u('v6.6', 'net/core/dev.c#x', 1), null);
  });

  test('folded: weights above 2^53 are rejected per line', () => {
    const e = assert.throws(() => LF.importText('big.folded', 'a 99999999999999999999\n'), /No valid/);
    assert.match(e.details[0], /2\^53/);
  });

  /* ---------------- Search and paths ---------------- */

  test('AT-01 search: three paths 40/25/20, coverage 85%', () => {
    const p = load('example.folded');
    assert.equal(p.total, 100);
    const r = LF.search(p, 'shared');
    assert.deepEqual(r.results.map((n) => n.total), [40, 25, 20]);
    assert.deepEqual(r.results.map(pathStr), [
      'app;do_syscall_64;send;shared',
      'ksoftirqd;handle_softirqs;net_rx_action;shared',
      'app;asm_common_interrupt;__handle_irq_event_percpu;shared',
    ]);
    assert.equal(r.coverage, 85);
    assert.equal(r.coveragePct, 85);
  });

  test('search: case-insensitive substring, exact option, annotations', () => {
    const p = load('example.folded');
    assert.equal(LF.search(p, 'SHAR').results.length, 3);
    assert.equal(LF.search(p, 'shar', { exact: true }).results.length, 0);
    assert.equal(LF.search(p, 'shared', { exact: true }).results.length, 3);
    assert.equal(LF.search(p, 'zzz').results.length, 0);
    assert.equal(LF.search(p, '   '), null);
    const k = load('kernel-annotated.folded');
    assert.equal(LF.search(k, 'do_syscall_64', { exact: true }).results.length, 1, 'exact ignores display annotation');
    assert.equal(LF.search(k, 'net_rx_action', { exact: true }).results.length, 0, 'exact does not merge compiler variants');
    assert.equal(LF.search(k, 'net_rx_action').results.length, 1);
  });

  test('search: identical prefixes are combined into one path per occurrence', () => {
    const p = LF.importText('m.folded', 'a;x;y 1\na;x;z 2\nb;x 4\n');
    const r = LF.search(p, 'x', { exact: true });
    assert.deepEqual(r.results.map((n) => [pathStr(n), n.total]), [['b;x', 4], ['a;x', 3]]);
  });

  test('AT-06 recursion: both occurrences searchable, coverage counts samples once', () => {
    const p = load('recursion.folded');
    const r = LF.search(p, 'f', { exact: true });
    assert.deepEqual(r.results.map((n) => [pathStr(n), n.total]), [['root;f', 10], ['root;f;f', 7]]);
    assert.equal(r.coverage, 10);
    assert.equal(r.outermost, 1);
    assert.equal(r.nested[r.results[1].id], 1);
  });

  test('search: partial match over several symbols counts each sample once', () => {
    const p = LF.importText('n.folded', 'a;net_rx;netif_rx 5\na;netif_rx 3\na;other 2\n');
    const r = LF.search(p, 'rx');
    assert.equal(r.matchedSymbols.length, 2);
    assert.equal(r.coverage, 8);
  });

  /* ---------------- Aggregation ---------------- */

  test('AT-03 aggregate shared: center 85, callers and callees', () => {
    const p = load('example.folded');
    const a = LF.aggregate(p, 'shared');
    assert.equal(a.total, 85);
    assert.equal(a.self, 0);
    assert.deepEqual(a.callers.children.map((t) => [t.name, t.total]), [['send', 40], ['net_rx_action', 25], ['__handle_irq_event_percpu', 20]]);
    assert.deepEqual(a.callees.children.map((t) => [t.name, t.total]), [['free', 35], ['copy', 30], ['ack', 20]]);
    const send = a.callers.children[0];
    assert.deepEqual(send.children.map((t) => t.name), ['do_syscall_64'], 'full caller chain kept');
    assert.deepEqual(send.children[0].children.map((t) => t.name), ['app']);
  });

  test('AT-04 aggregate keeps a weight breakdown by context', () => {
    const p = load('example.folded');
    const a = LF.aggregate(p, 'shared');
    const sorted = (o) => Object.keys(o).sort().map((k) => [k, o[k]]);
    assert.deepEqual(sorted(a.ctxW), [['hardirq', 20], ['softirq', 25], ['syscall', 40]]);
    assert.ok(a.mixed);
    const free = a.callees.children.find((t) => t.name === 'free');
    assert.deepEqual(sorted(free.ctxW), [['softirq', 25], ['syscall', 10]]);
  });

  test('AT-06 aggregate f: center 10 including 3 ending at the outer frame', () => {
    const p = load('recursion.folded');
    const a = LF.aggregate(p, 'f');
    assert.equal(a.total, 10);
    assert.equal(a.self, 3);
    assert.equal(a.occurrences.length, 1);
    assert.equal(a.nestedOccurrences.length, 1);
    assert.deepEqual(a.callees.children.map((t) => [t.name, t.total]), [['f', 7]]);
    assert.deepEqual(a.callees.children[0].children.map((t) => [t.name, t.total]), [['leaf', 7]]);
    assert.deepEqual(a.callers.children.map((t) => [t.name, t.total]), [['root', 10]]);
  });

  test('aggregate: samples ending at a center without callees are counted', () => {
    const p = LF.importText('l.folded', 'a;leaf 4\nb;leaf 6\n');
    const a = LF.aggregate(p, 'leaf');
    assert.equal(a.total, 10);
    assert.equal(a.self, 10);
    assert.equal(a.callees.children.length, 0);
  });

  test('aggregate: interrupted callers are marked, not treated as direct calls', () => {
    const p = load('contexts.folded');
    const a = LF.aggregate(p, 'asm_common_interrupt');
    const caller = a.callers.children[0];
    assert.equal(caller.name, 'ksys_read');
    assert.equal(caller.interruptW, 5);
  });

  /* ---------------- Contexts ---------------- */

  test('AT-04 contexts: syscall, SoftIRQ, HardIRQ; app;other unknown', () => {
    const p = load('example.folded');
    assert.equal(ctx(p, ['app', 'do_syscall_64', 'send', 'shared']), 'syscall');
    assert.equal(ctx(p, ['ksoftirqd', 'handle_softirqs', 'net_rx_action', 'shared']), 'softirq');
    assert.equal(ctx(p, ['app', 'asm_common_interrupt', '__handle_irq_event_percpu', 'shared']), 'hardirq');
    assert.equal(ctx(p, ['app', 'other']), 'unknown');
    assert.equal(ctx(p, ['app']), 'unknown');
  });

  test('AT-08 contexts: user, syscall, nested interrupt, sibling returns to syscall', () => {
    const p = load('contexts.folded');
    const base = ['proc', 'main', 'work', 'entry_SYSCALL_64_after_hwframe', 'do_syscall_64', '__x64_sys_read', 'ksys_read'];
    assert.equal(ctx(p, ['proc', 'main']), 'user', 'known user frame');
    assert.equal(ctx(p, ['proc', 'main', 'work']), 'user', 'caller of syscall entry');
    assert.equal(ctx(p, ['proc', 'main', 'compute']), 'user', 'inherits from user frame');
    assert.equal(ctx(p, base.slice(0, 4)), 'syscall');
    assert.equal(ctx(p, base), 'syscall');
    assert.equal(ctx(p, base.concat(['asm_common_interrupt'])), 'hardirq');
    const leaf = base.concat(['asm_common_interrupt', 'common_interrupt', '__common_interrupt', 'handle_edge_irq', 'handle_irq_event', '__handle_irq_event_percpu', 'nic_irq_handler']);
    assert.equal(ctx(p, leaf), 'hardirq');
    assert.equal(ctx(p, base.concat(['vfs_read'])), 'syscall', 'sibling outside interrupt');
    assert.equal(ctx(p, base.concat(['vfs_read', 'copy_to_user'])), 'syscall');
    assert.equal(node(p, base.concat(['asm_common_interrupt'])).edge, 'interrupt');
    const d = LF.describeContext(p, node(p, ['proc', 'main', 'work']));
    assert.match(d.how, /Caller of syscall entry entry_SYSCALL_64_after_hwframe/);
    const d2 = LF.describeContext(p, node(p, base.concat(['vfs_read'])));
    assert.match(d2.how, /Inherited from/);
  });

  test('contexts: SoftIRQ on interrupt exit, idle, kernel threads, annotations', () => {
    const p = load('kernel-annotated.folded');
    const idle = ['swapper', 'common_startup_64_[k]', 'start_secondary_[k]', 'cpu_startup_entry_[k]', 'do_idle_[k]'];
    assert.equal(ctx(p, idle), 'kernel');
    assert.equal(ctx(p, idle.concat(['asm_common_interrupt_[k]', 'common_interrupt_[k]', 'irq_exit_rcu_[k]'])), 'hardirq');
    const soft = idle.concat(['asm_common_interrupt_[k]', 'common_interrupt_[k]', 'irq_exit_rcu_[k]', '__irq_exit_rcu_[k]', 'handle_softirqs_[k]']);
    assert.equal(ctx(p, soft), 'softirq');
    assert.equal(ctx(p, soft.concat(['net_rx_action.isra.0_[k]', '__napi_poll_[k]'])), 'softirq');
    assert.equal(ctx(p, ['app', '[libc.so.6]']), 'user', 'user module placeholder');
    assert.equal(ctx(p, ['app', '[libc.so.6]', '__GI___libc_read']), 'user');
    assert.equal(ctx(p, ['app', '[libc.so.6]', '__GI___libc_read', 'entry_SYSCALL_64_after_hwframe_[k]', 'do_syscall_64_[k]', 'ksys_read_[k]']), 'syscall');
    const lost = node(p, ['app', 'unwinder_lost_[k]', 'mystery_[k]']);
    assert.equal(lost.c.ctx, 'unknown', 'kernel annotation alone does not establish a context');
    const inc = LF.importText('i.folded', 'p;main;work;entry_SYSCALL_64_after_hwframe;x 1\np;main;work;__switch_to_[k] 1\np;main;work;syscall_return_via_sysret_[k] 1\n');
    assert.equal(ctx(inc, ['p', 'main', 'work', '__switch_to_[k]']), 'unknown', 'incomplete stack below user space');
    assert.equal(node(inc, ['p', 'main', 'work', '__switch_to_[k]']).c.kind, 'incomplete');
    assert.equal(ctx(inc, ['p', 'main', 'work', 'syscall_return_via_sysret_[k]']), 'syscall', 'syscall return trampoline');
    assert.equal(lost.c.domain, 'kernel');
    assert.equal(ctx(p, ['kworker/1:0', 'ret_from_fork_asm_[k]', 'ret_from_fork_[k]', 'kthread_[k]', 'worker_thread_[k]', 'process_one_work_[k]', 'do_work_[k]']), 'kernel');
    assert.equal(ctx(p, ['kworker/1:0', 'ret_from_fork_asm_[k]']), 'unknown', 'ret_from_fork alone is not evidence');
  });

  test('contexts: missing annotations never prove user space', () => {
    const p = LF.importText('u.folded', 'proc;some_function;other_function 3\n');
    assert.equal(ctx(p, ['proc', 'some_function']), 'unknown');
    assert.equal(ctx(p, ['proc', 'some_function', 'other_function']), 'unknown');
  });

  test('contexts: HardIRQ interrupting SoftIRQ restores SoftIRQ for siblings; exit path', () => {
    const p = LF.importText(
      'n.folded',
      'ksoftirqd/0;handle_softirqs;net_rx_action;poll;asm_common_interrupt;common_interrupt;__handle_irq_event_percpu;h 2\n' +
        'ksoftirqd/0;handle_softirqs;net_rx_action;poll;deliver 3\n' +
        'proc;main;entry_SYSCALL_64;do_syscall_64;sys_x;asm_sysvec_apic_timer_interrupt;irqentry_exit;preempt_schedule_irq;__schedule 1\n' +
        'proc;main;asm_exc_page_fault;exc_page_fault;handle_mm_fault 1\n' +
        'irq/42-nic;ret_from_fork_asm;ret_from_fork;kthread;irq_thread;irq_thread_fn;handle_irq_event;nic_thread 1\n'
    );
    const base = ['ksoftirqd/0', 'handle_softirqs', 'net_rx_action', 'poll'];
    assert.equal(ctx(p, base.concat(['asm_common_interrupt', 'common_interrupt', '__handle_irq_event_percpu', 'h'])), 'hardirq');
    assert.equal(ctx(p, base.concat(['deliver'])), 'softirq');
    assert.equal(ctx(p, base), 'softirq', 'interrupted frame keeps its own context');
    const sys = ['proc', 'main', 'entry_SYSCALL_64', 'do_syscall_64', 'sys_x', 'asm_sysvec_apic_timer_interrupt'];
    assert.equal(ctx(p, sys), 'hardirq');
    assert.equal(ctx(p, sys.concat(['irqentry_exit'])), 'syscall', 'interrupt exit returns to the interrupted syscall');
    assert.equal(ctx(p, sys.concat(['irqentry_exit', 'preempt_schedule_irq', '__schedule'])), 'syscall');
    assert.equal(ctx(p, ['proc', 'main', 'asm_exc_page_fault', 'exc_page_fault', 'handle_mm_fault']), 'kernel', 'user page fault');
    const thr = ['irq/42-nic', 'ret_from_fork_asm', 'ret_from_fork', 'kthread', 'irq_thread', 'irq_thread_fn', 'handle_irq_event', 'nic_thread'];
    assert.equal(ctx(p, thr), 'kernel', 'threaded IRQ is not HardIRQ');
  });

  test('contexts: conflicting evidence is Unknown', () => {
    const p = LF.importText('c.folded', 'p;handle_softirqs;net_rx_action;do_syscall_64;x 1\np;main;kthread;y 1\n');
    assert.equal(ctx(p, ['p', 'handle_softirqs', 'net_rx_action', 'do_syscall_64']), 'unknown');
    assert.equal(node(p, ['p', 'handle_softirqs', 'net_rx_action', 'do_syscall_64']).c.kind, 'conflict');
    assert.equal(ctx(p, ['p', 'main', 'kthread']), 'unknown');
  });

  test('contexts: unsupported architecture symbols produce a warning', () => {
    const p = LF.importText('a.folded', 'p;el0t_64_sync;el0_svc;do_el0_svc;invoke_syscall;x 1\n');
    assert.ok(p.warnings.some((w) => /arm64/.test(w.message)));
  });

  /* ---------------- Bootlin ---------------- */

  test('AT-05 Bootlin URL for v6.6 net_rx_action', () => {
    assert.equal(LF.bootlin.url('v6.6', 'net_rx_action'), 'https://elixir.bootlin.com/linux/v6.6/ident/net_rx_action');
    assert.equal(LF.bootlin.url('latest', 'tcp_recvmsg'), 'https://elixir.bootlin.com/linux/latest/ident/tcp_recvmsg');
    assert.equal(LF.bootlin.url('v6.10-rc3', 'x'), 'https://elixir.bootlin.com/linux/v6.10-rc3/ident/x');
  });

  test('Bootlin: lookup normalization strips annotations, offsets, compiler suffixes', () => {
    const n = LF.bootlin.normalizeSymbol;
    assert.equal(n('net_rx_action.isra.0_[k]'), 'net_rx_action');
    assert.equal(n('tcp_ack.constprop.0.isra.0'), 'tcp_ack');
    assert.equal(n('foo.part.3'), 'foo');
    assert.equal(n('bar.cold'), 'bar');
    assert.equal(n('baz.llvm.1234567890'), 'baz');
    assert.equal(n('mlx5e_napi_poll+0x1a/0x5b0'), 'mlx5e_napi_poll');
    assert.equal(n('mlx5e_napi_poll [mlx5_core]'), 'mlx5e_napi_poll');
    assert.equal(n('do_syscall_64_[k]'), 'do_syscall_64');
  });

  test('Bootlin: invalid versions and symbols produce no URL; segments are encoded', () => {
    const u = LF.bootlin.url;
    assert.equal(u('6.6', 'x'), null);
    assert.equal(u('v6.6/../../evil', 'x'), null);
    assert.equal(u('v6', 'x'), null);
    assert.equal(u('v6.6', '../x'), null);
    assert.equal(u('v6.6', 'a b'), null);
    assert.equal(u('v6.6', 'std::vector'), null);
    assert.equal(u(' v6.6 ', ' x '), 'https://elixir.bootlin.com/linux/v6.6/ident/x');
  });

  test('Bootlin: synthetic roots, comm roots and unresolved addresses are skipped', () => {
    const p = load('kernel-annotated.folded');
    assert.equal(LF.bootlin.lookupFor(p.root).ok, false);
    assert.equal(LF.bootlin.lookupFor(node(p, ['swapper'])).ok, false);
    assert.equal(LF.bootlin.lookupFor(node(p, ['app', '[libc.so.6]'])).ok, false);
    assert.equal(LF.bootlin.lookupForName('[unknown]').ok, false);
    assert.equal(LF.bootlin.lookupForName('ffffffff81234567').ok, false);
    const r = LF.bootlin.lookupFor(node(p, ['app', '[libc.so.6]', '__GI___libc_read', 'entry_SYSCALL_64_after_hwframe_[k]']));
    assert.deepEqual([r.ok, r.symbol], [true, 'entry_SYSCALL_64_after_hwframe']);
  });

  /* ---------------- SVG reconstruction (browser only) ---------------- */

  test('AT-07 SVG: shuffled groups, truncated label, Self / unresolved 10', () => {
    const p = svg('shuffled.svg');
    assert.equal(p.format, 'svg');
    assert.equal(p.total, 1250, 'thousands separators parsed');
    const LONG = 'parent_function_with_a_rather_long_name_for_truncation';
    const r = LF.search(p, LONG);
    assert.equal(r.results.length, 1, 'full title is searchable');
    const parent = r.results[0];
    assert.equal(pathStr(parent), 'main;' + LONG);
    assert.equal(parent.total, 100);
    assert.deepEqual(parent.children.map((c) => [c.name, c.total]), [['child_a', 60], ['child_b', 30]]);
    assert.equal(parent.self, 10);
    assert.equal(node(p, ['main', 'std::vector<int>::push_back(int const&)']).total, 150, 'escaped characters decoded');
    assert.equal(node(p, ['main', 'sibling', 'a&b']).total, 40);
    assert.equal(p.stats.ambiguousParents + p.stats.unattached + p.stats.inconsistent, 0);
    assert.ok(node(p, ['main']).svg.fill.startsWith('rgb('), 'original color kept');
  });

  test('SVG: icicle layout reconstructs the same tree', () => {
    const p = svg('icicle.svg');
    assert.ok(p.stats.inverted);
    assert.equal(p.total, 1250);
    assert.equal(node(p, ['main', 'parent_function_with_a_rather_long_name_for_truncation']).self, 10);
  });

  test('SVG: children exceeding a parent are flagged, never negative', () => {
    const p = svg('inconsistent.svg');
    const par = node(p, ['main', 'parent']);
    assert.equal(par.total, 50);
    assert.equal(par.self, 0);
    assert.equal(par.inconsistent, 10);
    assert.ok(p.warnings.some((w) => /exceed/.test(w.message)));
  });

  test('SVG: active content is reported and labels stay text', () => {
    const p = svg('script.svg');
    assert.ok(p.warnings.some((w) => /Active SVG content ignored/.test(w.message)));
    assert.ok(p.symbolIndex.has("<img src=x onerror=window.__lfInjected='xss'>"));
    assert.equal(g.__lfInjected, undefined);
  });

  test('SVG: malformed XML, non-flamegraph SVG and wrong content are errors', () => {
    if (!hasDom) skip('needs DOMParser (browser only)');
    assert.throws(() => load('malformed.svg'), /Malformed XML/);
    assert.throws(() => load('not-a-flamegraph.svg'), /No flame graph frames|Unsupported SVG layout/);
    assert.throws(() => LF.importText('x.svg', 'a;b 1\n', env()), /does not contain XML/);
    assert.throws(() => LF.importText('x.svg', '<!DOCTYPE html><html></html>', env()), /HTML/);
  });

  test('SVG: boundary rounding with two plausible parents is reported', () => {
    if (!hasDom) skip('needs DOMParser (browser only)');
    const t = (name, n, pct, x, y, w) => '<g><title>' + name + ' (' + n + ' samples, ' + pct + '%)</title><rect x="' + x + '" y="' + y + '" width="' + w + '" height="15.0"/></g>';
    const doc =
      '<svg xmlns="http://www.w3.org/2000/svg">' +
      t('all', 100, '100', 10, 100, 100) +
      t('left', 50, '50.00', 10, 84, 50) +
      t('right', 50, '50.00', 60, 84, 50) +
      t('edge', 1, '1.00', 60, 68, 0) +
      t('big_left_child', 49, '49.00', 10, 68, 49) +
      '</svg>';
    const p = LF.importText('amb.svg', doc, env());
    assert.equal(p.stats.ambiguousParents, 1);
    assert.equal(node(p, ['right', 'edge']).ambiguousParent, true, 'assigned to the parent with room for it');
    assert.ok(p.warnings.some((w) => /more than one plausible parent/.test(w.message)));
  });

  test('SVG: a call path split into two sibling frames is merged', () => {
    if (!hasDom) skip('needs DOMParser (browser only)');
    const t = (name, n, pct, x, y, w) => '<g><title>' + name + ' (' + n + ' samples, ' + pct + '%)</title><rect x="' + x + '" y="' + y + '" width="' + w + '" height="15.0"/></g>';
    const doc =
      '<svg xmlns="http://www.w3.org/2000/svg">' +
      t('all', 100, '100', 10, 100, 100) +
      t('p', 100, '100.00', 10, 84, 100) +
      t('f', 20, '20.00', 10, 68, 20) +
      t('f.part.0', 30, '30.00', 30, 68, 30) +
      t('f', 50, '50.00', 60, 68, 50) +
      t('y', 50, '50.00', 60, 52, 50) +
      '</svg>';
    const p = LF.importText('split.svg', doc, env());
    const f = node(p, ['p', 'f']);
    assert.equal(f.total, 70);
    assert.equal(f.self, 20);
    assert.deepEqual(f.children.map((c) => [c.name, c.total]), [['y', 50]]);
    assert.equal(LF.search(p, 'f', { exact: true }).results.length, 1, 'one path, not two');
    assert.equal(p.stats.mergedFrames, 1);
  });

  test('SVG: real flamegraph.pl output parses (when generated by the runner)', () => {
    if (!hasDom) skip('needs DOMParser (browser only)');
    if (!FX['generated/flamegraph-pl.svg']) skip('flamegraph.pl not available');
    const p = LF.importText('fg.svg', FX['generated/flamegraph-pl.svg'], env());
    const f = LF.importText('fg.folded', FX['generated/flamegraph-pl.folded']);
    assert.equal(p.total, f.total);
    const r = LF.search(p, 'parent_function_with_a_rather_long_name_for_truncation');
    assert.equal(r.results[0].total, 100);
  });
})(typeof window !== 'undefined' ? window : globalThis);
