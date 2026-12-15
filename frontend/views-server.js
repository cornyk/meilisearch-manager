// Server pages: overview, tasks and batches, API keys, operations and the
// request console. mainViews() at the end joins all views and dispatches the
// hooks that app.js calls (onShow, onTick, submitModal, ...).

const TASK_STATUSES = ['enqueued', 'processing', 'succeeded', 'failed', 'canceled'];
const TASK_TYPES = ['documentAdditionOrUpdate', 'documentEdition', 'documentDeletion', 'settingsUpdate', 'indexCreation',
  'indexDeletion', 'indexUpdate', 'indexSwap', 'indexCompaction', 'taskCancelation', 'taskDeletion', 'dumpCreation',
  'snapshotCreation', 'export', 'upgradeDatabase', 'networkTopologyChange'];
// API key actions (Meilisearch 1.20 to 1.60). One string, so that the names do
// not look like UI message keys ("keys.get") to the i18n test.
const KEY_ACTIONS = ('* search documents.* documents.add documents.get documents.delete ' +
  'indexes.* indexes.create indexes.get indexes.update indexes.delete indexes.swap indexes.compact ' +
  'tasks.* tasks.get tasks.cancel tasks.delete tasks.compact settings.* settings.get settings.update ' +
  'stats.* stats.get metrics.* metrics.get dumps.* dumps.create snapshots.* snapshots.create ' +
  'version keys.get keys.create keys.update keys.delete experimental.get experimental.update export ' +
  'network.get network.update webhooks.* webhooks.get webhooks.create webhooks.update webhooks.delete ' +
  'chatCompletions chats.* chats.get chats.delete chatsSettings.* chatsSettings.get chatsSettings.update ' +
  'fields.post dynamicSearchRules.* dynamicSearchRules.get dynamicSearchRules.create dynamicSearchRules.update ' +
  'dynamicSearchRules.delete *.get').split(' ');
// Request bodies offered when a route is picked in the console.
const BODY_TEMPLATES = {
  'POST /indexes': { uid: 'movies', primaryKey: 'id' },
  'PATCH /indexes/{index}': { primaryKey: 'id' },
  'POST /indexes/{index}/search': { q: '', limit: 20 },
  'POST /multi-search': { queries: [{ indexUid: 'movies', q: '' }] },
  'POST /indexes/{index}/facet-search': { facetName: 'genre', facetQuery: '' },
  'POST /indexes/{index}/similar': { id: 1, embedder: 'default' },
  'POST /indexes/{index}/documents': [{ id: 1 }],
  'PUT /indexes/{index}/documents': [{ id: 1 }],
  'POST /indexes/{index}/documents/fetch': { limit: 20, offset: 0 },
  'POST /indexes/{index}/documents/delete': { filter: '' },
  'POST /indexes/{index}/documents/delete-batch': [1, 2],
  'POST /indexes/{index}/documents/edit': { function: 'doc.title = doc.title.to_upper()', filter: '' },
  'PATCH /indexes/{index}/settings': { rankingRules: DEFAULT_RANKING },
  'POST /swap-indexes': [{ indexes: ['a', 'b'] }],
  'POST /keys': { name: '', description: '', actions: ['search'], indexes: ['*'], expiresAt: null },
  'PATCH /keys/{key}': { name: '', description: '' },
  'PATCH /experimental-features': {},
  'POST /export': { url: 'http://127.0.0.1:7700', apiKey: '', indexes: { '*': {} } },
  'POST /webhooks': { url: 'https://example.com/hook', headers: {} },
  'POST /logs/stderr': { target: 'info' },
};

function emptyTasks() {
  return { mode: 'tasks', items: [], next: null, total: null, loading: false, error: '', seq: 0,
    statuses: [], type: '', indexUid: '', uids: '', selected: [] };
}
function emptyConsole() {
  return { method: 'GET', path: '/version', body: '', contentType: 'application/json', busy: false,
    resp: null, error: '', history: [], showHeaders: false };
}

function serverViews() {
  return {
    recentTasks: [], runningTasks: 0, overviewError: '',
    tasks: emptyTasks(),
    keys: { items: [], loading: false, error: '', reveal: {} },
    ops: { webhooks: null, webhooksError: '', network: '', networkError: '', metrics: '', metricsError: '', loading: false },
    con: emptyConsole(),
    taskStatuses: TASK_STATUSES, taskTypes: TASK_TYPES, keyActions: KEY_ACTIONS, apiRoutes: API_ROUTES,

    resetServerViews() {
      this.recentTasks = []; this.runningTasks = 0; this.overviewError = '';
      this.tasks = emptyTasks();
      this.keys = { items: [], loading: false, error: '', reveal: {} };
      this.ops = { webhooks: null, webhooksError: '', network: '', networkError: '', metrics: '', metricsError: '', loading: false };
      const hist = this.con.history;
      this.con = { ...emptyConsole(), history: hist };
    },

    // ---------- Overview ----------
    async loadOverview() {
      const conn = this.conn;
      try {
        const [recent, running] = await Promise.all([
          this.call('GET', '/tasks?limit=10'),
          this.call('GET', '/tasks?statuses=enqueued,processing&limit=1'),
        ]);
        if (conn !== this.conn) return;
        this.recentTasks = recent.results;
        this.runningTasks = running.total ?? running.results.length;
        this.overviewError = '';
      } catch (e) { if (conn === this.conn) this.overviewError = errText(e); }
    },
    taskIndex(tk) { return tk.indexUid || (tk.details?.swaps ? tk.details.swaps.map((s) => s.indexes.join('↔')).join(', ') : ''); },
    taskSummary(tk) {
      const d = tk.details || {};
      const parts = [];
      if (d.receivedDocuments != null) parts.push(this.t('task.received', { n: fmtNum(d.receivedDocuments) }));
      if (d.indexedDocuments != null) parts.push(this.t('task.indexed', { n: fmtNum(d.indexedDocuments) }));
      if (d.deletedDocuments != null) parts.push(this.t('task.deleted', { n: fmtNum(d.deletedDocuments) }));
      if (d.editedDocuments != null) parts.push(this.t('task.edited', { n: fmtNum(d.editedDocuments) }));
      if (d.originalFilter) parts.push(d.originalFilter);
      if (d.primaryKey) parts.push('primaryKey: ' + d.primaryKey);
      if (tk.type === 'settingsUpdate') parts.push(Object.keys(d).join(', '));
      if (d.matchedTasks != null) parts.push(this.t('task.matched', { n: fmtNum(d.matchedTasks) }));
      if (d.dumpUid) parts.push(d.dumpUid);
      return parts.join(' · ');
    },

    // ---------- Tasks and batches ----------
    tasksQuery(from) {
      const t = this.tasks;
      const q = new URLSearchParams();
      q.set('limit', '50');
      if (from != null) q.set('from', String(from));
      if (t.statuses.length) q.set('statuses', t.statuses.join(','));
      if (t.type) q.set('types', t.type);
      if (t.indexUid.trim()) q.set('indexUids', t.indexUid.trim());
      if (t.uids.trim()) q.set(t.mode === 'batches' ? 'batchUids' : 'uids', t.uids.replace(/\s+/g, ''));
      return q.toString();
    },
    // filterQuery is tasksQuery without paging, for cancel and delete by filter.
    filterQuery(statuses) {
      const t = this.tasks;
      const q = new URLSearchParams();
      q.set('statuses', statuses.join(','));
      if (t.type) q.set('types', t.type);
      if (t.indexUid.trim()) q.set('indexUids', t.indexUid.trim());
      if (t.uids.trim()) q.set('uids', t.uids.replace(/\s+/g, ''));
      return q.toString();
    },
    async loadTasks(more = false) {
      const t = this.tasks;
      const seq = ++t.seq;
      t.loading = true; t.error = '';
      if (!more) t.selected = [];
      try {
        const r = await this.call('GET', `/${t.mode}?` + this.tasksQuery(more ? t.next : null));
        if (seq !== t.seq) return;
        t.items = more ? t.items.concat(r.results) : r.results;
        t.next = r.next; t.total = r.total ?? null;
      } catch (e) {
        if (seq === t.seq) { t.error = errText(e); if (!more) t.items = []; }
      } finally {
        if (seq === t.seq) t.loading = false;
      }
    },
    setTaskMode(mode) { if (this.tasks.mode !== mode) { this.tasks.mode = mode; this.loadTasks(); } },
    toggleStatus(s) {
      const t = this.tasks;
      t.statuses = t.statuses.includes(s) ? t.statuses.filter((x) => x !== s) : t.statuses.concat(s);
      this.loadTasks();
    },
    isTaskSel(tk) { return this.tasks.selected.includes(tk.uid); },
    toggleTask(tk) {
      const s = this.tasks.selected;
      this.tasks.selected = s.includes(tk.uid) ? s.filter((x) => x !== tk.uid) : s.concat(tk.uid);
    },
    get selectedTasks() { return this.tasks.items.filter((x) => this.isTaskSel(x)); },
    showTask(tk) {
      this.detail = { ...emptyDetail(), kind: this.tasks.mode === 'batches' && this.view === 'tasks' ? 'batch' : 'task', title: '#' + tk.uid, task: tk, raw: prettyText(rawOf(tk)) };
    },
    async openTask(uid) {
      const still = this.stay();
      try {
        const tk = await this.call('GET', '/tasks/' + uid);
        if (!still()) return;
        this.detail = { ...emptyDetail(), kind: 'task', title: '#' + uid, task: tk, raw: prettyText(rawOf(tk)) };
      } catch (e) { this.toast(errText(e), 'err'); }
    },
    async openBatch(uid) {
      const still = this.stay();
      try {
        const b = await this.call('GET', '/batches/' + uid);
        if (!still()) return;
        this.detail = { ...emptyDetail(), kind: 'batch', title: this.t('tasks.batch', { uid }), task: b, raw: prettyText(rawOf(b)) };
      } catch (e) { this.toast(errText(e), 'err'); }
    },
    async taskDocuments(uid) {
      const d = this.detail; // an answer for a panel closed meanwhile goes nowhere
      try {
        const out = await api.ConsoleSend(this.conn, { method: 'GET', path: `/tasks/${uid}/documents`, body: '', contentType: '' });
        if (out.status >= 300) { this.toast(this.consoleError(out), 'err'); return; }
        d.raw = out.body;
        d.title = this.t('tasks.payload', { uid });
      } catch (e) { this.toast(errText(e), 'err'); }
    },
    cancelTasks(uids) {
      this.ask({
        title: this.t('tasks.cancelTitle', { n: uids.length }), body: this.t('tasks.cancelBody'), items: uids.map((u) => '#' + u), ok: this.t('tasks.cancel'),
        run: () => this.enqueue('POST', '/tasks/cancel?uids=' + uids.join(','), undefined, this.t('tasks.cancelTask'), () => this.loadTasks()),
      });
    },
    cancelMatching() {
      const q = this.filterQuery(['enqueued', 'processing']);
      this.ask({
        title: this.t('tasks.cancelAllTitle'), body: this.t('tasks.cancelAllBody', { q: decodeURIComponent(q) }), ok: this.t('tasks.cancel'),
        run: () => this.enqueue('POST', '/tasks/cancel?' + q, undefined, this.t('tasks.cancelTask'), () => this.loadTasks()),
      });
    },
    deleteTasks(uids) {
      this.ask({
        title: this.t('tasks.deleteTitle', { n: uids.length }), body: this.t('tasks.deleteBody'), items: uids.map((u) => '#' + u), ok: this.t('tasks.delete'),
        run: () => this.enqueue('DELETE', '/tasks?uids=' + uids.join(','), undefined, this.t('tasks.deleteTask'), () => this.loadTasks()),
      });
    },
    deleteMatching() {
      const st = this.tasks.statuses.filter((s) => FINISHED.includes(s));
      const q = this.filterQuery(st.length ? st : FINISHED);
      this.ask({
        title: this.t('tasks.deleteAllTitle'), body: this.t('tasks.deleteAllBody', { q: decodeURIComponent(q) }), ok: this.t('tasks.delete'),
        run: () => this.enqueue('DELETE', '/tasks?' + q, undefined, this.t('tasks.deleteTask'), () => this.loadTasks()),
      });
    },
    statusCls(s) { return 'ts-' + s; },

    // ---------- API keys ----------
    async loadKeys() {
      const k = this.keys;
      k.loading = true; k.error = '';
      try {
        const out = [];
        for (let offset = 0; ; offset += 200) {
          const r = await this.call('GET', `/keys?offset=${offset}&limit=200`);
          out.push(...r.results);
          if (out.length >= r.total || !r.results.length) break;
        }
        k.items = out;
      } catch (e) { k.error = errText(e); } finally { k.loading = false; }
    },
    maskKey(key) { return key ? key.slice(0, 6) + '…' + key.slice(-4) : ''; },
    openKeyEditor(key) {
      this.openModal('key', key ? key.uid : '');
      this.modal.form = key
        ? { name: key.name || '', description: key.description || '', actions: key.actions, indexes: key.indexes.join(', '), expiresAt: key.expiresAt, uid: key.uid, edit: true }
        : { name: '', description: '', actions: ['search'], indexes: '*', expiresAt: '', uid: '', edit: false };
    },
    toggleAction(a) {
      const f = this.modal.form;
      f.actions = f.actions.includes(a) ? f.actions.filter((x) => x !== a) : f.actions.concat(a);
    },
    async submitKey(m) {
      const f = m.form;
      if (f.edit) {
        await this.call('PATCH', '/keys/' + enc(m.key), { name: f.name.trim() || null, description: f.description.trim() || null });
      } else {
        if (!f.actions.length) { m.error = this.t('keys.noActions'); return; }
        const body = { name: f.name.trim() || null, description: f.description.trim() || null, actions: f.actions,
          indexes: splitList(f.indexes).length ? splitList(f.indexes) : ['*'], expiresAt: null };
        if (f.expiresAt) body.expiresAt = new Date(f.expiresAt).toISOString();
        if (f.uid.trim()) body.uid = f.uid.trim();
        const key = await this.call('POST', '/keys', body);
        this.toast(this.t('keys.created', { name: key.name || key.uid }), 'ok');
      }
      this.closeModal();
      await this.loadKeys();
    },
    askDeleteKey(key) {
      this.ask({
        title: this.t('keys.deleteTitle', { name: key.name || key.uid }), body: this.t('keys.deleteBody'), ok: this.t('keys.delete'),
        run: async () => { await this.call('DELETE', '/keys/' + enc(key.uid)); await this.loadKeys(); this.toast(this.t('keys.deleted'), 'ok'); },
      });
    },
    openToken(key) {
      this.openModal('token');
      this.modal.form = { uid: key?.uid || '', rules: '{\n  "*": {}\n}', expires: '', token: '' };
    },
    async makeToken(m) {
      const f = m.form;
      const key = this.keys.items.find((k) => k.uid === f.uid);
      m.error = '';
      try {
        f.token = await api.TenantToken(key?.key || '', f.uid, f.rules, f.expires ? Math.floor(new Date(f.expires).getTime() / 1000) : 0);
      } catch (e) { m.error = errText(e); }
    },
    get searchKeys() { return this.keys.items.filter((k) => k.actions.includes('search') || k.actions.includes('*')); },

    // ---------- Operations ----------
    async loadOps() {
      this.loadWebhooks();
      if (this.features.network !== false) this.loadNetwork();
    },
    async loadWebhooks() {
      const o = this.ops;
      try {
        const r = await this.call('GET', '/webhooks');
        o.webhooks = r.results; o.webhooksError = '';
      } catch (e) { o.webhooks = null; o.webhooksError = errText(e); }
    },
    async loadNetwork() {
      const o = this.ops;
      try { o.network = prettyText(rawOf(await this.call('GET', '/network'))); o.networkError = ''; } catch (e) { o.network = ''; o.networkError = errText(e); }
    },
    async loadMetrics() {
      const o = this.ops;
      try {
        const out = await api.ConsoleSend(this.conn, { method: 'GET', path: '/metrics', body: '', contentType: '' });
        if (out.status >= 300) throw new Error(this.consoleError(out));
        o.metrics = out.body; o.metricsError = '';
      } catch (e) { o.metricsError = errText(e); }
    },
    async toggleFeature(name) {
      const on = !this.features[name];
      const conn = this.conn;
      try {
        const r = await this.call('PATCH', '/experimental-features', { [name]: on });
        if (conn === this.conn) this.features = r;
        this.toast(this.t(on ? 'ops.featureOn' : 'ops.featureOff', { name }), 'ok');
      } catch (e) { this.toast(errText(e), 'err'); }
    },
    askDump() {
      this.ask({ title: this.t('ops.dumpTitle'), body: this.t('ops.dumpBody'), danger: false, ok: this.t('ops.create'),
        run: () => this.enqueue('POST', '/dumps', undefined, this.t('ops.dumpTask')) });
    },
    askSnapshot() {
      this.ask({ title: this.t('ops.snapshotTitle'), body: this.t('ops.snapshotBody'), danger: false, ok: this.t('ops.create'),
        run: () => this.enqueue('POST', '/snapshots', undefined, this.t('ops.snapshotTask')) });
    },
    askCompactTasks() {
      this.ask({ title: this.t('ops.compactTasksTitle'), body: this.t('ops.compactTasksBody'), typed: this.conn, ok: this.t('idx.compact'),
        run: async () => { await this.call('POST', '/tasks/compact'); this.toast(this.t('ops.compactTasksDone'), 'ok'); } });
    },
    openWebhook(w) {
      this.openModal('webhook', w?.uuid || '');
      this.modal.form = { url: w?.url || '', headers: w ? toJSONText(w.headers || {}, 2) : '{}' };
    },
    async submitWebhook(m) {
      const f = m.form;
      let headers;
      try { headers = parseJSON(f.headers || '{}'); } catch (e) { m.error = this.t('docs.badJson', { err: e.message }); return; }
      const body = { url: f.url.trim(), headers };
      if (m.key) await this.call('PATCH', '/webhooks/' + enc(m.key), body);
      else await this.call('POST', '/webhooks', body);
      this.closeModal();
      await this.loadWebhooks();
    },
    askDeleteWebhook(w) {
      this.ask({ title: this.t('ops.webhookDeleteTitle'), body: w.url, ok: this.t('keys.delete'),
        run: async () => { await this.call('DELETE', '/webhooks/' + enc(w.uuid)); await this.loadWebhooks(); } });
    },
    async saveNetwork() {
      let v;
      try { v = parseJSON(this.ops.network); } catch (e) { this.toast(this.t('docs.badJson', { err: e.message }), 'err'); return; }
      this.ask({ title: this.t('ops.networkSaveTitle'), body: this.t('ops.networkSaveBody'), ok: this.t('common.save'),
        run: async () => {
          const r = await this.call('PATCH', '/network', v);
          if (r?.taskUid != null) this.trackTask(r.taskUid, this.t('ops.networkTask'), () => this.loadNetwork());
          else this.loadNetwork();
        } });
    },
    openExportRemote() {
      this.openModal('remote');
      this.modal.form = { url: '', apiKey: '', indexes: '*', filter: '', payloadSize: '' };
    },
    async submitRemote(m) {
      const f = m.form;
      const indexes = {};
      for (const p of splitList(f.indexes)) indexes[p] = f.filter.trim() ? { filter: f.filter.trim() } : {};
      const body = { url: f.url.trim(), indexes };
      if (f.apiKey) body.apiKey = f.apiKey;
      if (f.payloadSize.trim()) body.payloadSize = f.payloadSize.trim();
      await this.enqueue('POST', '/export', body, this.t('ops.exportTask', { url: body.url }));
      this.closeModal();
    },
    async setLogLevel(target) {
      try { await this.call('POST', '/logs/stderr', { target }); this.toast(this.t('ops.logSet', { t: target }), 'ok'); } catch (e) { this.toast(errText(e), 'err'); }
    },
    get featureNames() { return Object.keys(this.features || {}); },

    // ---------- Request console ----------
    get routeMatches() {
      const p = this.con.path.split('?')[0];
      return API_ROUTES.filter(([m, path]) => m === this.con.method && this.routeFits(path, p)).map((r) => r[2]);
    },
    routeFits(pattern, path) {
      const re = new RegExp('^' + pattern.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{[^}]+\}/g, '[^/]+') + '/?$');
      return re.test(path);
    },
    pickRoute(ev) {
      const v = ev.target.value;
      ev.target.value = '';
      if (!v) return;
      const [m, path] = v.split(' ');
      const c = this.con;
      c.method = m;
      c.path = path.replace('{index}', this.index || '{index}');
      const tpl = BODY_TEMPLATES[m + ' ' + path];
      c.body = tpl ? toJSONText(tpl, 2) : '';
      c.contentType = 'application/json';
      this.$nextTick(() => this.$refs.conPath?.focus());
    },
    get conHasBody() { return ['POST', 'PUT', 'PATCH', 'DELETE'].includes(this.con.method); },
    get conBlocked() {
      if (!this.readOnly) return false;
      const m = this.con.method;
      if (m === 'GET') return false;
      if (m !== 'POST') return true;
      const p = this.con.path.split('?')[0].replace(/\/$/, '');
      return !/^\/(multi-search|indexes\/[^/]+\/(search|facet-search|similar|fields|documents\/fetch)|dynamic-search-rules|render-template)$/.test(p);
    },
    async consoleSend() {
      const c = this.con;
      if (c.busy || this.conBlocked) return;
      c.busy = true; c.error = ''; c.resp = null;
      const conn = this.conn;
      const req = { method: c.method, path: c.path.trim(), body: this.conHasBody ? c.body : '', contentType: c.contentType };
      const entry = req.method + ' ' + req.path;
      c.history = [{ ...req, label: entry }].concat(c.history.filter((h) => h.label !== entry || h.body !== req.body)).slice(0, 30);
      try {
        const r = await api.ConsoleSend(conn, req);
        if (conn !== this.conn) return;
        // Very large answers are shown as they are (re-indenting them would stall the UI).
        r.pretty = r.body.length < 4 << 20 && (r.headers || []).some(([k, v]) => k === 'Content-Type' && v.includes('json')) ? prettyText(r.body) : r.body;
        c.resp = r;
        const uid = /"taskUid"\s*:\s*(\d+)/.exec(r.body);
        if (uid && r.status === 202) this.trackTask(Number(uid[1]), entry);
        else if (req.method !== 'GET' && r.status < 300) this.refreshServer(true);
      } catch (e) {
        if (conn === this.conn) c.error = errText(e);
      } finally {
        if (conn === this.conn) c.busy = false;
      }
    },
    consoleCancel() { api.ConsoleCancel(this.conn); },
    useHistory(h) { Object.assign(this.con, { method: h.method, path: h.path, body: h.body, contentType: h.contentType || 'application/json' }); },
    consoleError(out) {
      try { const e = JSON.parse(out.body); if (e.message) return `${e.message} (${e.code || out.status})`; } catch (e) { /* not JSON */ }
      return `HTTP ${out.status}: ${out.body.slice(0, 200)}`;
    },
    // curlFor writes an equivalent curl command. The API key is left as
    // $MEILI_API_KEY so that it is not copied around by accident.
    curlFor(method, path, body, contentType = 'application/json') {
      const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
      let s = `curl -X ${method} ${q((this.connInfo?.url || '') + path)}`;
      s += ' \\\n  -H "Authorization: Bearer $MEILI_API_KEY"';
      if (body) s += ` \\\n  -H ${q('Content-Type: ' + contentType)} \\\n  --data-binary ${q(body)}`;
      return s;
    },
    copyConsoleCurl() { const c = this.con; this.copy(this.curlFor(c.method, c.path.trim(), this.conHasBody ? c.body : '', c.contentType)); },
    formatConsoleBody() {
      try { parseJSON(this.con.body); this.con.body = prettyText(this.con.body); } catch (e) { this.toast(this.t('docs.badJson', { err: e.message }), 'err'); }
    },
    get statusClass() { const s = this.con.resp?.status || 0; return s < 300 ? 'ok' : s < 500 ? 'warn' : 'err'; },
  };
}

// mainViews joins the views and implements the hooks used by app.js.
function mainViews() {
  return mix(indexViews(), serverViews(), {
    resetViews() { this.resetIndexView(); this.resetServerViews(); },
    onShow(force = false) {
      if (!this.server) return;
      switch (this.view) {
        case 'overview': this.loadOverview(); break;
        case 'index': this.indexShow(force); break;
        case 'tasks': this.loadTasks(); break;
        case 'keys': this.loadKeys(); break;
        case 'ops': this.loadOps(); break;
      }
    },
    onTick() {
      if (this.view === 'overview') this.loadOverview();
      if (this.view === 'tasks' && !this.tasks.selected.length && this.tasks.items.length <= 50) this.loadTasks();
      if (this.view === 'index' && this.tab === 'stats') this.loadIndexStats();
    },
    onTaskFinished() {
      if (this.view === 'tasks') this.loadTasks();
      if (this.view === 'overview') this.loadOverview();
    },
    onEscape() {
      if (this.detail.kind) this.closeDetail();
      else if (this.docs.selected.length) this.docs.selected = [];
    },
    onViewKey(ev, typing, mod) {
      if (mod && ev.key === 'Enter' && this.view === 'console') { ev.preventDefault(); this.consoleSend(); }
    },
    async submitModal(m) {
      switch (m.type) {
        case 'createIndex': case 'renameIndex': case 'swap': await this.submitIndexModal(m); return;
        case 'docEdit': await this.submitDocModal(m); return;
        case 'editFn': await this.submitEditFn(m); return;
        case 'import': await this.submitImport(m); return;
        case 'export': await this.submitExport(m); return;
        case 'settingsSave': await this.submitSettings(m); return;
        case 'key': await this.submitKey(m); return;
        case 'token': await this.makeToken(m); return;
        case 'webhook': await this.submitWebhook(m); return;
        case 'remote': await this.submitRemote(m); return;
      }
      this.closeModal();
    },
  });
}
