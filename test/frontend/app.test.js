// The UI core in app.js: start, connections, tasks, long operations, dialogs,
// keyboard and layout. The views have their own tests (views.test.js).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { load, plain, settle, deferred, element, key } = require('./harness.js');
const { CONNS, state, start, open, http, index, tasks } = require('./server.js');

test('start: settings, language before the config, no connection opened', async () => {
  const p = await start({ LoadConfig: () => state([CONNS[0]]) });
  assert.deepEqual(p.calls.map((c) => c[0]), ['GetSettings', 'ApplyLanguage', 'LoadConfig']);
  assert.equal(p.ui.conn, '', 'a single connection must not open by itself');
  assert.deepEqual([p.root.dataset.theme, p.document.title], ['dark', p.ui.t('app.title')]);
  const q = load({ runtime: false });
  const ready = q.ui.init();
  await q.advance(6000);
  await ready;
  assert.equal(q.ui.configError, q.ui.t('err.runtime'));
});

test('preferences', async () => {
  const p = await start({ GetSettings: () => Promise.reject('x') });
  p.ui.setTheme('light');
  p.ui.setLanguage('zh-CN');
  await settle();
  assert.deepEqual([p.root.dataset.theme, p.root.lang, p.storage['msm-theme']], ['light', 'zh-CN', 'light']);
  p.backend.SaveSettings = () => Promise.reject('disk');
  p.ui.setTheme('auto');
  await settle();
  assert.deepEqual([p.toasts(), 'theme' in p.root.dataset], [['err: disk'], false]);
  p.backend.OpenConfig = () => Promise.reject(new Error('no editor'));
  await p.ui.openConfig();
  assert.equal(p.toasts().at(-1), 'err: no editor');
});

test('connecting loads the statistics and every page of indexes', async () => {
  const many = Array.from({ length: 1500 }, (_, i) => ({ uid: 'i' + i }));
  const p = await open({ 'GET /indexes': (q) => ({ results: many.slice(+q.get('offset'), +q.get('offset') + 1000), total: 1500 }) });
  const { ui } = p;
  assert.deepEqual([ui.connecting, ui.status.a, ui.indexes.length, ui.view], [false, 'ok', 1500, 'overview']);
  assert.deepEqual([ui.since('1.20'), ui.since('1.60'), plain(ui.featureNames)], [true, false, ['metrics', 'network']]);
  ui.server.version = '';
  assert.equal(ui.since('9.0'), true, 'an unknown version is not refused');
});

test('index list: counts, filter, totals', async () => {
  const { ui } = await open();
  assert.deepEqual(plain(ui.indexRows.map((x) => [x.uid, x.docs, x.indexing])), [['movies', 1200, false], ['songs', 34, true]]);
  ui.indexFilter = 'SON';
  assert.equal(ui.indexRows.length, 1);
  assert.equal(ui.totalDocs, 1234);
  assert.deepEqual(plain(ui.serverChips.map((c) => c.v)).slice(0, 3), ['2', '1,234', '2.0 KB']);
  assert.equal(ui.serverChips.length, 4);
  ui.index = 'movies';
  assert.equal(ui.indexInfo.docs, 1200, 'found although the filter hides it');
  ui.stats = null;
  assert.deepEqual([ui.serverChips.length, ui.totalDocs], [0, 0]);
});

test('a key that may not read everything still shows what it may', async () => {
  const p = await open({ 'GET /stats': () => Promise.reject('no stats') });
  const { ui } = p;
  assert.deepEqual([ui.statsError, ui.indexes.length, ui.status.a], ['no stats', 2, 'ok']);
  p.http['GET /indexes'] = () => Promise.reject('no indexes');
  await ui.refreshServer();
  assert.deepEqual([ui.indexesError, ui.status.a, p.toasts()], ['no indexes', 'error', ['err: no indexes']]);
});

test('connection errors, and an attempt that was left', async () => {
  const p = await start({ Connect: () => Promise.reject('refused') });
  const { ui } = p;
  await ui.selectConn('a');
  assert.deepEqual([ui.connectError, ui.status.a, ui.server, ui.connecting], ['refused', 'error', null, false]);
  for (const end of ['resolve', 'reject']) {
    const slow = deferred();
    p.backend.Connect = (name) => (name === 'a' ? slow.promise : { server: { version: '1.20.0' } });
    ui.selectConn('a');
    await ui.selectConn('b');
    slow[end](end === 'resolve' ? { server: { version: '9' } } : 'late');
    await settle();
    assert.deepEqual([ui.conn, ui.connectError, ui.server.version], ['b', '', '1.20.0']);
  }
  await ui.selectConn('nope');
  assert.equal(ui.conn, 'b');
  const slow = deferred();
  p.backend.Connect = () => slow.promise;
  ui.selectConn('a');
  await ui.disconnect('a');
  slow.resolve({ server: { version: '9' } });
  await settle();
  assert.deepEqual([ui.conn, ui.server, ui.connecting], ['', null, false]);
  await ui.refreshAll();
  await ui.refreshServer();
  p.backend.Connect = () => Promise.reject('refused');
  await ui.selectConn('a');
  p.backend.Connect = () => ({ server: { version: '1.30.0', experimental: 'broken' } });
  await ui.refreshAll();
  assert.deepEqual([ui.server.version, plain(ui.features)], ['1.30.0', {}], 'refresh connects again after an error');
});

test('an unknown jump host must be confirmed', async () => {
  const p = await start({ Connect: () => ({ hostKey: { host: 'jump', fingerprint: 'SHA256:x' } }), TrustHostKey: () => null });
  const { ui } = p;
  await ui.selectConn('a');
  assert.deepEqual([ui.modal.type, ui.hostKeyPending, ui.server, ui.connecting], ['hostKey', true, null, false]);
  p.backend.Connect = () => ({ server: { version: '1.30.0' } });
  ui.onKey(key('Enter'));
  await settle();
  assert.deepEqual([p.called('TrustHostKey'), ui.modal.type, ui.hostKeyPending, !!ui.server], [[['a', 'SHA256:x']], '', false, true]);
});

test('refresh: an answer for a connection that was left is ignored', async () => {
  const p = await open();
  const { ui } = p;
  const slow = deferred();
  p.http['GET /stats'] = (q, b, conn) => (conn === 'a' ? slow.promise : { databaseSize: 7, indexes: {} });
  ui.refreshServer();
  await ui.selectConn('b');
  slow.resolve({ databaseSize: 99, indexes: {} });
  await settle();
  assert.equal(ui.stats.databaseSize, 7);
});

test('reloading the config keeps open connections that did not change', async () => {
  const p = await open();
  const { ui } = p;
  ui.go('index', 'movies');
  p.backend.LoadConfig = () => state(CONNS, ['a']);
  await ui.reloadConfig();
  assert.deepEqual([ui.view, ui.index, p.called('Connect').length, p.toasts()], ['index', 'movies', 1, ['ok: ' + ui.t('cfg.reloaded')]]);
  await ui.applyState(state(CONNS, []));
  assert.deepEqual([ui.view, p.called('Connect').length], ['overview', 2], 'a changed connection connects again');
  await ui.applyState(state([CONNS[1]], []));
  assert.deepEqual([ui.conn, ui.server, plain(ui.status)], ['', null, {}]);
  await ui.applyState(state(null, [], { error: 'line 3' }));
  assert.equal(ui.configError, 'line 3');
});

test('connection editor: required fields, secrets, test, copy', async () => {
  const p = await start({ GetConnection: () => ({ name: 'a', url: 'https://h', useSsh: true, sshHost: 'j', sshUser: 'u', authMode: 'password', hasPassword: true, hasApiKey: true }) });
  const { ui } = p;
  p.document.invalid = element();
  assert.deepEqual([plain(ui.connMissing), ui.connMissingText], [[], '']);
  await ui.openConnEditor();
  Object.assign(ui.modal.form, { useSsh: true, authMode: 'key' });
  assert.equal(ui.bad('name'), false);
  await ui.testConn();
  await settle();
  assert.deepEqual(plain(ui.connMissing), ['name', 'url', 'sshHost', 'sshUser', 'sshKeyFile']);
  assert.deepEqual([ui.bad('url'), p.document.invalid.focused, p.called('TestConnection').length], [true, 1, 0]);
  assert.ok(ui.connMissingText.includes(ui.t('field.sshKeyFile')));
  ui.modal.form.authMode = 'password';
  assert.ok(ui.connMissing.includes('sshPassword'));
  await ui.confirmModal();
  assert.deepEqual([ui.modal.type, ui.modal.busy], ['conn', false]);

  await ui.openConnEditor('a');
  assert.deepEqual([ui.modal.form.apiKey, ui.modal.form.secretsFrom, ui.connMissing.length], ['', 'a', 0]);
  for (const [typed, want] of [[' host:7700 ', 'http://host:7700'], ['https://x', 'https://x'], ['', '']]) {
    ui.modal.form.url = typed;
    ui.fixUrl();
    assert.equal(ui.modal.form.url, want);
  }
  ui.modal.form.url = 'h';
  p.backend.TrustTestHostKey = () => null;
  for (const [answer, ok, warn, text] of [
    [{ hostKey: { host: 'j', fingerprint: 'F' } }, false, true, ui.t('hk.title')],
    [{ server: { version: '1.5', keyError: 'denied' } }, false, true, ui.t('conn.testKeyLimited', { err: 'denied' })],
    [{ server: { version: '1.5' } }, true, undefined, ui.t('conn.testOk', { v: '1.5' })],
  ]) {
    p.backend.TestConnection = () => answer;
    if (ui.modal.test?.hostKey) await ui.trustTestKey(); else await ui.testConn();
    assert.deepEqual([ui.modal.test.ok, ui.modal.test.warn, ui.modal.test.text], [ok, warn, text]);
  }
  p.backend.TestConnection = () => Promise.reject('refused');
  await ui.testConn();
  assert.deepEqual([ui.modal.test.text, ui.modal.testing], ['refused', false]);
  ui.modal.test = { hostKey: { fingerprint: 'F' } };
  p.backend.TrustTestHostKey = () => Promise.reject('changed');
  await ui.trustTestKey();
  assert.equal(ui.modal.test.text, 'changed');
  ui.duplicateConn();
  assert.deepEqual([ui.modal.key, ui.modal.form.name], ['', ui.t('conn.copyOf', { name: 'a' })]);
  ui.closeModal();
  p.backend.GetConnection = () => Promise.reject('gone');
  await ui.openConnEditor('a');
  assert.deepEqual([ui.modal.type, p.toasts().at(-1)], ['', 'err: gone']);
});

test('saving: new connections open, edited ones do not, a rename is followed', async () => {
  const p = await open({}, { GetConnection: (name) => ({ name, url: 'h' }), SaveConnection: () => state(CONNS, ['a']) });
  const { ui } = p;
  await ui.openConnEditor('b');
  await ui.confirmModal();
  assert.deepEqual([ui.conn, p.called('Connect').length, p.called('SaveConnection')[0][1].url], ['a', 1, 'http://h']);
  p.backend.SaveConnection = () => state([{ name: 'a2' }, CONNS[1]]);
  await ui.openConnEditor('a');
  ui.modal.form.name = ' a2 ';
  await ui.confirmModal();
  assert.equal(ui.conn, 'a2');
  p.backend.SaveConnection = () => state([{ name: 'a2' }, CONNS[1], { name: 'c' }], ['a2']);
  await ui.openConnEditor();
  Object.assign(ui.modal.form, { name: 'c', url: 'h' });
  await ui.confirmModal();
  assert.equal(ui.conn, 'c');
  p.backend.DeleteConnection = () => Promise.reject('busy');
  ui.askDeleteConn('c');
  await ui.confirmModal();
  assert.deepEqual([ui.modal.error, ui.conn], ['busy', 'c']);
  p.backend.DeleteConnection = () => state([CONNS[1]]);
  await ui.confirmModal();
  assert.deepEqual([ui.conn, ui.server], ['', null]);
});

test('changed settings are not lost without asking', async () => {
  const p = await index('settings');
  const { ui } = p;
  ui.sets.drafts.stopWords.text = 'the\na';
  assert.equal(ui.unsavedOf('a'), 1);
  ui.pickIndex('movies'); // the same one: nothing is lost
  assert.equal(ui.modal.type, '');
  ui.pickIndex('songs');
  assert.deepEqual([ui.modal.type, ui.index], ['confirm', 'movies']);
  ui.closeModal();
  assert.equal(ui.sets.drafts.stopWords.text, 'the\na');
  ui.pickConn('b');
  assert.deepEqual([ui.modal.type, ui.conn], ['confirm', 'a']);
  await ui.confirmModal();
  await settle();
  assert.deepEqual([ui.conn, ui.modal.type], ['b', '']);
  await ui.selectConn('a');
  ui.go('index', 'movies');
  await settle();
  ui.sets.drafts.stopWords.text = 'x';
  await ui.disconnect('a');
  assert.deepEqual([ui.modal.type, p.called('Disconnect').length], ['confirm', 0]);
  await ui.confirmModal();
  assert.deepEqual([p.called('Disconnect'), ui.conn, ui.modal.type], [[['a']], '', '']);
  await ui.selectConn('a');
  ui.pickConn('a');
  ui.pickIndex('songs');
  await settle();
  assert.equal(ui.index, 'songs');
  p.backend.Disconnect = () => Promise.reject('busy');
  await ui.disconnect('a');
  assert.deepEqual([ui.conn, p.toasts().at(-1)], ['a', 'err: busy']);
});

test('a connection closed while idle leaves the page as it is', async () => {
  const p = await open();
  const { ui } = p;
  p.emit('conn:idle', 'b');
  assert.equal(p.toasts().length, 0);
  p.emit('conn:idle', 'a');
  assert.deepEqual([ui.conn, ui.indexes.length, plain(ui.status), p.toasts()], ['a', 2, {}, ['info: ' + ui.t('conn.idleClosed', { name: 'a' })]]);
  p.backend.Connect = () => Promise.reject('refused');
  await ui.selectConn('b');
  p.emit('conn:idle', 'b');
  assert.equal(ui.status.b, 'error', 'an error shown stays');
});

test('automatic refresh: not hidden, not behind a dialog, can be turned off', async () => {
  const p = await open({}, {}, { storage: { 'msm-auto': '2' } });
  const n = () => p.requests('GET /stats').length;
  const first = n();
  await p.advance(2000);
  assert.equal(n(), first + 1);
  p.document.hidden = true;
  await p.advance(4000);
  p.document.hidden = false;
  p.ui.openModal('swap');
  await p.advance(4000);
  p.ui.closeModal();
  assert.equal(n(), first + 1);
  p.ui.autoRefresh = 0;
  p.ui.saveAutoRefresh();
  await p.advance(9000);
  assert.deepEqual([n(), p.storage['msm-auto']], [first + 1, '0']);
});

test('tasks are followed to their end', async () => {
  const p = await open(tasks(['enqueued', 'processing', 'succeeded']));
  const { ui } = p;
  let done = 0;
  await ui.enqueue('POST', '/dumps', undefined, 'Dump', () => { done++; throw new Error('shown by the view'); });
  assert.deepEqual([ui.tracked.length, p.toasts()], [1, ['info: ' + ui.t('task.enqueued', { label: 'Dump', uid: 7 })]]);
  await p.advance(500);
  assert.equal(ui.tracked[0].status, 'enqueued');
  await p.advance(3000);
  assert.deepEqual([ui.tracked.length, done, p.toasts().at(-1)], [0, 1, 'ok: ' + ui.t('task.succeeded', { label: 'Dump', uid: 7 })]);

  for (const [end, want] of [[{ status: 'failed', error: { message: 'disk' } }, 'err: ' + ui.t('task.failed', { label: 'x', uid: 8, err: 'disk' })], [{ status: 'canceled' }, 'info: ' + ui.t('task.canceled', { label: 'x', uid: 8 })]]) {
    p.http['GET /tasks/8'] = () => end;
    ui.trackTask(8, 'x', () => { done++; }, true);
    await p.advance(1000);
    assert.deepEqual([p.toasts().at(-1), done], [want, 1]);
  }
  p.http['GET /tasks/9'] = () => Promise.reject('timeout');
  ui.trackTask(9, 'x');
  await p.advance(52000);
  assert.deepEqual([ui.tracked.length, p.toasts().at(-1)], [0, 'err: ' + ui.t('task.lost', { label: 'x', uid: 9, err: 'timeout' })]);
  p.http['POST /dumps'] = () => ({ ok: true });
  await ui.enqueue('POST', '/dumps', undefined, 'Dump', () => { done++; });
  assert.deepEqual([done, ui.tracked.length], [2, 0], 'an answer without a task is done at once');
});

test('tasks belong to the connection they were started on', async () => {
  const slow = deferred();
  const p = await open({ ...tasks(['enqueued']), 'POST /dumps': () => slow.promise });
  const { ui } = p;
  ui.enqueue('POST', '/dumps', undefined, 'Dump', () => assert.fail('not on this page'));
  await ui.selectConn('b');
  slow.resolve({ taskUid: 7 });
  await settle();
  assert.deepEqual([ui.tracked.length, p.toasts()], [0, ['info: ' + ui.t('task.enqueued', { label: 'Dump', uid: 7 })]]);
  await p.advance(5000);
  assert.equal(p.requests('GET /tasks/7').length, 0);
  ui.trackTask(7, 'x');
  await ui.selectConn('a');
  await p.advance(5000);
  assert.equal(p.requests('GET /tasks/7').length, 0, 'no task number of b is asked on a');
});

test('long operations: progress, end, cancel, tasks', async () => {
  const p = await open(tasks(['succeeded']), { CancelOp: () => null });
  const { ui } = p;
  ui.startOp('', 'x');
  ui.cancelOp();
  assert.deepEqual([ui.modal.type, ui.opPct, ui.opText], ['', 0, '']);
  ui.startOp('op1', 'Import');
  p.emit('op:progress', { id: 'op0', done: 99, total: 100 });
  p.emit('op:progress', { id: 'op1', done: 25, total: 100, docs: 1000 });
  assert.deepEqual([ui.opPct, ui.opText], [25, ui.t('op.progress', { n: '1,000' })]);
  ui.onKey(key('Escape'));
  assert.equal(ui.modal.type, 'op', 'a running operation cannot be hidden by accident');
  ui.cancelOp();
  assert.deepEqual(p.called('CancelOp'), [['op1']]);
  p.emit('op:done', { id: 'op1', docs: 2000, tasks: [7], error: '', canceled: false });
  assert.deepEqual([ui.opPct, ui.opText, ui.tracked.length], [100, ui.t('op.imported', { n: '2,000', t: 1 }), 1]);
  for (const [more, want] of [[{ canceled: true }, ui.t('op.canceled', { n: '5' })], [{ error: 'disk' }, ui.t('op.failedAfter', { n: '5' })], [{ path: '/f' }, ui.t('op.exported', { n: '5', path: '/f' })]]) {
    ui.startOp('op2', 'x');
    p.emit('op:done', { id: 'op2', docs: 5, error: '', ...more });
    assert.equal(ui.opText, want);
  }
  ui.onKey(key('Escape'));
  assert.equal(ui.modal.type, '');
});

test('an operation that ends before its dialog opens does not hang', async () => {
  const p = await index('documents');
  const { ui } = p;
  p.backend.ImportDocuments = () => { p.emit('op:done', { id: 'op7', docs: 3, tasks: [7], error: '', canceled: false }); return 'op7'; };
  p.backend.PickImportFile = () => ({ path: '/f.json', name: 'f.json', format: 'json', size: 1 });
  await ui.importDocs();
  await ui.confirmModal();
  assert.deepEqual([ui.modal.op.finished, ui.opPct, ui.tracked.length], [true, 100, 1], 'and its tasks are followed once');
});

test('confirmations: typed text, errors, no second start', async () => {
  const p = await open();
  const { ui } = p;
  let runs = 0;
  ui.ask({ title: 'T', body: 'B', items: ['x'], typed: 'movies', run: () => { runs++; return Promise.reject('no'); } });
  assert.deepEqual([ui.modal.ok, plain(ui.modal.items), ui.modal.danger], [ui.t('common.ok'), ['x'], true]);
  await ui.confirmModal();
  assert.equal(runs, 0);
  ui.modal.confirmText = 'movies';
  ui.confirmModal();
  await ui.confirmModal();
  await settle();
  assert.deepEqual([runs, ui.modal.error, ui.modal.busy], [1, 'no', false]);
  ui.ask({ title: 'T', run: async () => { ui.closeModal(); throw new Error('later'); } });
  await ui.confirmModal();
  assert.equal(p.toasts().at(-1), 'err: later', 'an error after the dialog closed is still shown');
  ui.openModal('');
  assert.equal(ui.modal.type, '');
  ui.openModal('unknown');
  await ui.confirmModal();
  assert.equal(ui.modal.type, '');
});

test('keyboard', async () => {
  const p = await open();
  const { ui } = p;
  const press = (k, props) => { const ev = key(k, props); ui.onKey(ev); return ev; };
  const input = { target: { tagName: 'INPUT', type: 'text' } };
  ui.menu = 'index';
  ui.closeMenu('other');
  assert.equal(ui.menu, 'index');
  press('Escape');
  assert.equal(ui.menu, '');
  ui.menu = 'x';
  ui.closeMenu('x');
  assert.equal(ui.menu, '');
  press('b', { ctrlKey: true, ...input });
  assert.equal(ui.sideCollapsed, false);
  press('b', { ctrlKey: true });
  assert.deepEqual([ui.sideCollapsed, p.storage['msm-side']], [true, 'collapsed']);
  ui.toggleSide();
  const n = p.requests('GET /stats').length;
  assert.equal(press('F5').prevented, 1);
  await settle();
  assert.equal(p.requests('GET /stats').length, n + 1);
  let saved = 0;
  ui.ask({ title: 'T', run: () => { saved++; } });
  press('Enter', { target: { tagName: 'BUTTON' } });
  press('Enter');
  await settle();
  assert.equal(saved, 1);
  ui.openCreateIndex();
  press('Enter', { ctrlKey: true, target: { tagName: 'TEXTAREA' } });
  await settle();
  assert.equal(p.requests('POST /indexes').length, 1);
  ui.openCreateIndex();
  press('Escape');
  assert.equal(ui.modal.type, '');
  ui.detail.kind = 'doc';
  press('Escape');
  assert.equal(ui.detail.kind, '');
  ui.docs.selected = ['1'];
  press('Escape');
  assert.equal(ui.docs.selected.length, 0);
  ui.view = 'console';
  press('Enter', { ctrlKey: true, ...input });
  await settle();
  assert.equal(p.called('ConsoleSend').length, 1);
});

test('Tab stays inside an open dialog', async () => {
  const p = await open();
  const { ui } = p;
  ui.openCreateIndex();
  ui.onKey(key('Tab'));
  const [first, off, last] = [element(), element({ disabled: true }), element()];
  p.document.modal = { querySelectorAll: () => [first, off, last] };
  p.document.activeElement = last;
  const ev = key('Tab');
  ui.onKey(ev);
  assert.deepEqual([ev.prevented, first.focused], [1, 1]);
  p.document.activeElement = first;
  ui.onKey(key('Tab', { shiftKey: true }));
  assert.equal(last.focused, 1);
  const inside = key('Tab');
  ui.onKey(inside);
  assert.equal(inside.prevented, 0);
});

test('dragging pane edges', async () => {
  const p = await start({}, { storage: { 'msm-widths': '{"side":220}' } });
  const { ui } = p;
  p.refs.side = element({ width: 220 });
  p.refs.detail = element({ width: 400, parentElement: element({ width: 1000 }) });
  ui.startDrag('nav', { button: 0, clientX: 0 });
  ui.startDrag('side', { button: 2, clientX: 0 });
  assert.equal(ui.drag, null);
  for (const [which, to, want] of [['side', 50, 270], ['side', 900, 360], ['side', -900, 180], ['detail', -100, 500], ['detail', -900, 800], ['detail', 900, 320]]) {
    ui.startDrag(which, { button: 0, clientX: 0 });
    ui.startDrag('side', { button: 0, clientX: 7 });
    p.fire('mousemove', { buttons: 1, clientX: to });
    p.fire('mouseup');
    assert.deepEqual([ui.widths[which], ui.drag, p.listening('mousemove')], [want, null, 0], which + to);
  }
  ui.startDrag('side', { button: 0, clientX: 0 });
  p.fire('mousemove', { buttons: 0, clientX: 90 });
  assert.equal(ui.drag, null, 'released outside the window');
  ui.resetWidth('detail');
  assert.equal(p.storage['msm-widths'], '{"side":180,"nav":null,"detail":null}');
  assert.equal(p.run("clampWidth('detail', 9999, null)"), 800);
  assert.equal(load({ storage: { 'msm-widths': '{oops' } }).ui.widths.side, null);
});

test('messages, copying, saving, times', async () => {
  const p = await open({}, { CopyText: () => null, SaveText: () => '/f' });
  const { ui } = p;
  await ui.copy(5);
  await ui.saveText('n', 't');
  assert.deepEqual([p.called('CopyText'), p.called('SaveText'), p.toasts()], [[['5']], [['n', 't']], ['ok: ' + ui.t('toast.copied'), 'ok: ' + ui.t('toast.saved', { path: '/f' })]]);
  p.backend.SaveText = () => ''; // cancelled
  await ui.saveText('n', 't');
  assert.equal(p.toasts().length, 2);
  p.backend.CopyText = p.backend.SaveText = () => Promise.reject('no');
  await ui.copy();
  await ui.saveText('n', 't');
  assert.deepEqual(p.toasts().slice(-2), ['err: no', 'err: no']);
  await p.advance(3600);
  assert.equal(p.toasts().length, 2);
  await p.advance(9000);
  assert.equal(p.toasts().length, 0);
  assert.deepEqual([ui.fmtTime(''), ui.fmtTime('x')], ['', 'x']);
  assert.ok(!ui.fmtTime('2026-01-02T03:04:05Z', true).includes('2026'), 'today: only the time');
  assert.ok(ui.fmtTime('2025-06-02T03:04:05Z', true).includes('2025'));
  for (const [s, want] of [['', ''], ['PT0.0123S', '12 ms'], ['PT1.234S', '1.23s'], ['PT42.5S', '42.5s'], ['PT1H2M3S', '1h 2m'], ['P1DT1H', '1d 1h'], ['weird', 'weird']]) assert.equal(ui.fmtISODur(s), want);
});
