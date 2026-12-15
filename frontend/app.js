// UI core (one Alpine.js component, assembled from the view files). Backend
// methods are called through window.go.main.App (injected by Wails, returning
// Promises); events come through window.runtime. There is no build step.
// Depends on i18n.js, icons.js, format.js, json.js, routes.js and the
// views-*.js files, which define the parts mixed in below.

const api = new Proxy({}, {
  get: (_, name) => (...args) => window.go.main.App[name](...args),
});

function waitForWails(timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    (function check() {
      if (window.go?.main?.App && window.runtime) return resolve();
      if (Date.now() - start > timeoutMs) return reject(new Error('runtime'));
      setTimeout(check, 20);
    })();
  });
}

const errText = (e) => (typeof e === 'string' ? e : e?.message || String(e));
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } },
};
const enc = encodeURIComponent;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const emptyModal = () => ({
  type: '', value: '', key: '', items: [], error: '', busy: false, confirmText: '', title: '',
  form: null, test: null, testing: false, checked: false, unsaved: 0, // editors
  hostKey: null, op: null, // host key prompt, long operations
});
// Pane widths the user dragged, in pixels; null keeps the default.
const WIDTH_LIMITS = { side: [180, 360], nav: [170, 420], detail: [320, null] };
function loadWidths() {
  const w = { side: null, nav: null, detail: null };
  try { Object.assign(w, JSON.parse(store.get('msm-widths') || '{}')); } catch (e) { /* defaults */ }
  return w;
}
function saveWidths(w) { store.set('msm-widths', JSON.stringify(w)); }
function clampWidth(which, px, parent) {
  const [lo, hi] = WIDTH_LIMITS[which];
  // The detail panel may cover at most 80% of the area it sits in.
  const max = hi ?? Math.max(lo, (parent?.getBoundingClientRect().width || 1000) * 0.8);
  return Math.round(Math.min(max, Math.max(lo, px)));
}
// verCmp compares "1.20.0"-style versions.
function verCmp(a, b) {
  const pa = String(a || '0').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b || '0').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}
// mix merges objects keeping getters (a spread would evaluate them once).
function mix(...parts) {
  const out = {};
  for (const p of parts) Object.defineProperties(out, Object.getOwnPropertyDescriptors(p));
  return out;
}
const FINISHED = ['succeeded', 'failed', 'canceled'];

function coreView() {
  return {
    // Preferences
    settings: { theme: store.get('msm-theme') || 'auto', language: '' },
    lang: systemLang(),
    langs: LANGS,
    // Config
    configPath: '', configError: '', configCreated: false, connections: [],
    // Server
    conn: '', server: null, connecting: false, connectError: '', hostKeyPending: false, status: {},
    autoRefresh: Number(store.get('msm-auto') ?? 10), refreshing: false, lastRefresh: '', timer: null, connSeq: 0,
    stats: null, statsError: '', indexes: [], indexesError: '', indexFilter: '', features: {},
    // Navigation: the right side shows the overview, one index, or a server page.
    view: 'overview', index: '', tab: 'documents',
    // Tasks enqueued from this window and still running.
    tracked: [],
    // Layout
    widths: loadWidths(), sideCollapsed: store.get('msm-side') === 'collapsed', drag: null, menu: '',
    // Modal, toasts
    modal: emptyModal(), endedOps: {},
    toasts: [], toastSeq: 0,

    icon, highlight, fmtNum, fmtSize, fmtDur, preview, prettyText, rawOf,
    t(key, vars) { return translate(this.lang, key, vars); },

    async init() {
      this.applyTheme();
      try {
        await waitForWails();
      } catch (e) {
        this.configError = this.t('err.runtime');
        return;
      }
      // Settle the language before loading the config: a first start writes the
      // config template in that language.
      try {
        const s = await api.GetSettings();
        this.settings = { theme: s.theme, language: s.language };
      } catch (e) { /* keep defaults */ }
      this.applyTheme();
      this.applyLanguage();
      await api.ApplyLanguage(this.lang);
      window.runtime.EventsOn('op:progress', (p) => this.onOp(p, false));
      window.runtime.EventsOn('op:done', (p) => this.onOp(p, true));
      window.runtime.EventsOn('conn:idle', (name) => this.onIdle(name));
      this.startTimer();
      await this.reloadConfig(false);
    },

    // ---------- Preferences ----------
    applyTheme() {
      const th = this.settings.theme;
      const root = document.documentElement;
      if (th === 'light' || th === 'dark') root.dataset.theme = th;
      else delete root.dataset.theme;
      store.set('msm-theme', th);
    },
    applyLanguage() {
      this.lang = this.settings.language || systemLang();
      document.documentElement.lang = this.lang;
      document.title = this.t('app.title');
    },
    async saveSettings() {
      try {
        const s = await api.SaveSettings(this.settings, systemLang());
        this.settings = { theme: s.theme, language: s.language };
      } catch (e) {
        this.toast(errText(e), 'err');
      }
    },
    setTheme(th) { this.settings.theme = th; this.applyTheme(); this.saveSettings(); },
    setLanguage(l) { this.settings.language = l; this.applyLanguage(); this.saveSettings(); },
    saveAutoRefresh() { store.set('msm-auto', String(this.autoRefresh)); this.startTimer(); },
    startTimer() {
      clearInterval(this.timer);
      if (this.autoRefresh > 0) this.timer = setInterval(() => this.tick(), this.autoRefresh * 1000);
    },
    tick() {
      if (!this.conn || !this.server || this.refreshing || document.hidden || this.modal.type) return;
      this.refreshServer(true);
      this.onTick?.();
    },

    // ---------- Config ----------
    async reloadConfig(manual = true) {
      await this.applyState(await api.LoadConfig());
      if (!this.configError && manual) this.toast(this.t('cfg.reloaded'), 'ok');
    },
    // applyState shows a (re)loaded config. Connections that did not change stay
    // open (st.kept), and so does the page of the open one.
    async applyState(st) {
      this.configPath = st.configPath;
      this.configError = st.error;
      this.configCreated = st.created;
      this.connections = st.connections || [];
      const kept = st.kept || [];
      this.status = Object.fromEntries(Object.entries(this.status).filter(([name]) => kept.includes(name)));
      const keep = this.connInfo;
      if (keep && this.server && kept.includes(keep.name)) {
        await this.refreshServer(true);
        return;
      }
      this.connSeq++; // ignore a connection attempt still running
      this.connecting = false;
      this.resetServer();
      if (keep) await this.selectConn(keep.name);
      else this.conn = '';
    },
    async openConfig() {
      try { await api.OpenConfig(); } catch (e) { this.toast(errText(e), 'err'); }
    },
    get connInfo() { return this.connections.find((c) => c.name === this.conn); },
    get readOnly() { return !!this.connInfo?.readOnly; },

    // ---------- Connection editor ----------
    async openConnEditor(name = '') {
      let form = {
        name: '', url: '', apiKey: '', clearApiKey: false, skipTlsVerify: false, readOnly: false,
        useSsh: false, sshHost: '', sshPort: '', sshUser: '',
        authMode: 'agent', sshKeyFile: '', sshPassphrase: '', sshPassword: '', clearPassphrase: false, clearPassword: false,
        secretsFrom: '', hasApiKey: false, hasPassphrase: false, hasPassword: false,
      };
      if (name) {
        try {
          const f = await api.GetConnection(name);
          // Stored secrets never come back from the backend; empty fields keep them.
          form = { ...form, ...f, authMode: f.authMode || 'agent', apiKey: '', sshPassphrase: '', sshPassword: '', secretsFrom: name };
        } catch (e) { this.toast(errText(e), 'err'); return; }
      }
      this.openModal('conn', name);
      Object.assign(this.modal, { form, unsaved: this.unsavedOf(name) });
    },
    duplicateConn() {
      const m = this.modal;
      m.form = { ...m.form, name: this.t('conn.copyOf', { name: m.key }) };
      m.key = ''; m.test = null; m.error = ''; m.unsaved = 0;
    },
    // Required fields of the connection form that are still empty (shown after
    // the first attempt to test or save).
    get connMissing() {
      const f = this.modal.form;
      if (!f || this.modal.type !== 'conn') return [];
      const miss = [];
      if (!f.name.trim()) miss.push('name');
      if (!f.url.trim()) miss.push('url');
      if (f.useSsh) {
        if (!f.sshHost.trim()) miss.push('sshHost');
        if (!f.sshUser.trim()) miss.push('sshUser');
        if (f.authMode === 'key' && !f.sshKeyFile.trim()) miss.push('sshKeyFile');
        if (f.authMode === 'password' && !f.sshPassword && !f.hasPassword) miss.push('sshPassword');
      }
      return miss;
    },
    bad(field) { return !!this.modal.checked && this.connMissing.includes(field); },
    checkConn() {
      this.modal.checked = true;
      if (!this.connMissing.length) return true;
      this.$nextTick(() => document.querySelector('.modal .invalid')?.focus());
      return false;
    },
    get connMissingText() {
      const miss = this.modal.checked ? this.connMissing : [];
      if (!miss.length) return '';
      return this.t('conn.missing', { fields: miss.map((k) => this.t('field.' + k)).join(this.lang === 'en' ? ', ' : '、') });
    },
    // A URL typed without a scheme gets http:// (the usual Meilisearch setup).
    fixUrl() {
      const f = this.modal.form;
      const u = f.url.trim();
      if (u && !/^[a-z]+:\/\//i.test(u)) f.url = 'http://' + u;
    },
    async testConn() {
      const m = this.modal;
      m.test = null; m.error = '';
      this.fixUrl();
      if (!this.checkConn()) return;
      m.testing = true;
      try {
        const r = await api.TestConnection(m.form);
        if (r.hostKey) m.test = { ok: false, warn: true, text: this.t('hk.title'), hostKey: r.hostKey };
        else if (r.server.keyError) m.test = { ok: false, warn: true, text: this.t('conn.testKeyLimited', { err: r.server.keyError }) };
        else m.test = { ok: true, text: this.t('conn.testOk', { v: r.server.version }) };
      } catch (e) {
        m.test = { ok: false, text: errText(e) };
      } finally {
        m.testing = false;
      }
    },
    async trustTestKey() {
      try {
        await api.TrustTestHostKey(this.modal.test.hostKey.fingerprint);
        await this.testConn();
      } catch (e) { this.modal.test = { ok: false, text: errText(e) }; }
    },
    askDeleteConn(name) { this.openModal('connDelete', name); this.modal.unsaved = this.unsavedOf(name); },

    // ---------- Server ----------
    resetServer() {
      this.server = null; this.connectError = ''; this.stats = null; this.statsError = '';
      this.indexes = []; this.indexesError = ''; this.indexFilter = ''; this.features = {};
      this.view = 'overview'; this.index = ''; this.tracked = []; this.lastRefresh = '';
      this.resetViews?.();
    },
    async selectConn(name) {
      if (!this.connections.some((c) => c.name === name)) return;
      if (name !== this.conn) {
        this.conn = name;
        this.resetServer();
      }
      await this.connect();
    },
    // unsavedOf counts the changed settings that closing connection name loses.
    unsavedOf(name) { return name && this.conn === name ? this.unsavedSettings : 0; },
    // leaveSettings runs go, which shows another index or connection. It asks
    // first when changed settings would be lost.
    leaveSettings(go) { this.confirmLoss(this.unsavedSettings, go); },
    confirmLoss(n, go) {
      if (!n) { go(); return; }
      this.ask({ title: this.t('conn.unsavedTitle'), body: this.t('set.unsavedLeave', { uid: this.index, n }),
        ok: this.t('set.discard'), run: () => { this.closeModal(); go(); } });
    },
    pickConn(name) { if (name === this.conn) this.selectConn(name); else this.leaveSettings(() => this.selectConn(name)); },
    pickIndex(uid) { if (uid === this.index) this.go('index', uid); else this.leaveSettings(() => this.go('index', uid)); },
    // disconnect closes a connection; the open one leaves the choice to the user.
    // It asks first when changed settings would be lost.
    async disconnect(name, sure = false) {
      const n = this.unsavedOf(name);
      if (!sure && n) {
        this.ask({ title: this.t('conn.unsavedTitle'), body: this.t('conn.unsavedBody', { uid: this.index, n }),
          ok: this.t('conn.disconnect'), run: () => this.disconnect(name, true) });
        return;
      }
      try { await api.Disconnect(name); } catch (e) { this.toast(errText(e), 'err'); return; }
      this.clearStatus(name);
      if (this.conn === name) {
        this.connSeq++; // ignore a connection attempt still running
        this.connecting = false; this.hostKeyPending = false; this.conn = '';
        this.resetServer();
      }
      this.toast(this.t('conn.disconnected', { name }), 'ok');
    },
    clearStatus(name) {
      const { [name]: _, ...rest } = this.status;
      this.status = rest;
    },
    // onIdle: the backend closed a connection that was not used for a while.
    // The page stays as it is; the next request connects again.
    onIdle(name) {
      if (this.conn === name && !this.server) return; // never connected: keep the error shown
      this.clearStatus(name);
      if (this.conn !== name) return;
      this.toast(this.t('conn.idleClosed', { name }), 'info');
    },
    async connect() {
      const name = this.conn;
      const seq = ++this.connSeq;
      this.connecting = true; this.connectError = '';
      try {
        const r = await api.Connect(name);
        if (seq !== this.connSeq) return;
        if (r.hostKey) {
          // Shown behind the prompt, and after it if the user cancels.
          this.connectError = this.t('hk.pending', { host: r.hostKey.host });
          this.hostKeyPending = true;
          this.openModal('hostKey');
          this.modal.hostKey = r.hostKey;
          this.connecting = false;
          return;
        }
        this.hostKeyPending = false;
        this.status = { ...this.status, [name]: 'ok' };
        this.server = r.server;
        try { this.features = r.server.experimental ? parseJSON(r.server.experimental) : {}; } catch (e) { this.features = {}; }
        await this.refreshServer(true);
        if (this.view === 'index' && !this.indexes.some((x) => x.uid === this.index)) this.go('overview');
        else this.onShow?.();
      } catch (e) {
        if (seq !== this.connSeq) return;
        this.server = null;
        this.hostKeyPending = false;
        this.connectError = errText(e);
        this.status = { ...this.status, [name]: 'error' };
      } finally {
        if (seq === this.connSeq) this.connecting = false;
      }
    },
    // since reports whether the server is at least version v (true when the
    // version is unknown: the server will say so itself).
    since(v) { return !this.server?.version || verCmp(this.server.version, v) >= 0; },
    // refreshServer reloads the global statistics and the index list.
    async refreshServer(quiet = false) {
      const name = this.conn;
      if (!name) return;
      this.refreshing = true;
      try {
        const [stats, list] = await Promise.allSettled([this.call('GET', '/stats'), this.listIndexes()]);
        if (name !== this.conn) return;
        if (stats.status === 'fulfilled') { this.stats = stats.value; this.statsError = ''; } else this.statsError = errText(stats.reason);
        if (list.status === 'fulfilled') { this.indexes = list.value; this.indexesError = ''; } else this.indexesError = errText(list.reason);
        if (stats.status === 'rejected' && list.status === 'rejected') {
          this.status = { ...this.status, [name]: 'error' };
          if (!quiet) this.toast(errText(list.reason), 'err');
        } else this.status = { ...this.status, [name]: 'ok' };
        this.lastRefresh = new Date().toLocaleTimeString(this.lang, { hour12: false });
      } finally {
        this.refreshing = false;
      }
    },
    async listIndexes() {
      const out = [];
      for (let offset = 0; ; offset += 1000) {
        const page = await this.call('GET', `/indexes?offset=${offset}&limit=1000`);
        out.push(...page.results);
        if (out.length >= page.total || !page.results.length) break;
      }
      return out;
    },
    async refreshAll() {
      if (!this.conn) return;
      if (!this.server) return this.connect();
      await this.refreshServer();
      this.onShow?.(true);
    },
    // Index rows with document counts from /stats (absent when the key may not read stats).
    get indexRows() {
      const f = this.indexFilter.trim().toLowerCase();
      return this.indexes.filter((x) => !f || x.uid.toLowerCase().includes(f)).map((x) => this.withCounts(x));
    },
    withCounts(x) {
      const st = this.stats?.indexes?.[x.uid];
      return { ...x, docs: st?.numberOfDocuments, indexing: !!st?.isIndexing };
    },
    // The open index, also when the filter of the list hides it.
    get indexInfo() {
      const x = this.indexes.find((y) => y.uid === this.index);
      return x && this.withCounts(x);
    },
    get totalDocs() { return Object.values(this.stats?.indexes || {}).reduce((n, s) => n + (s.numberOfDocuments || 0), 0); },
    get serverChips() {
      const s = this.stats;
      if (!s) return [];
      const chips = [
        { k: this.t('srv.indexes'), v: fmtNum(this.indexes.length) },
        { k: this.t('srv.documents'), v: fmtNum(this.totalDocs) },
        { k: this.t('srv.dbSize'), v: fmtSize(s.databaseSize), title: s.usedDatabaseSize != null ? this.t('srv.usedSize', { n: fmtSize(s.usedDatabaseSize) }) : '' },
      ];
      if (s.lastUpdate) chips.push({ k: this.t('srv.lastUpdate'), v: this.fmtTime(s.lastUpdate, true) });
      return chips;
    },

    // ---------- Navigation ----------
    go(view, index = '') {
      this.menu = '';
      // The side panel belongs to the page it was opened on.
      if (view !== this.view || index !== this.index) this.closeDetail?.();
      if (view === 'index') {
        if (this.index !== index) { this.index = index; this.resetIndexView?.(); }
      }
      this.view = view;
      this.onShow?.();
    },
    setTab(tab) { this.tab = tab; this.onShow?.(); },

    // ---------- API ----------
    // stay returns a function telling whether the user is still on the same
    // connection and index: an answer that comes later belongs to another page.
    stay() {
      const { conn, index } = this;
      return () => conn === this.conn && index === this.index;
    },
    // call sends one request and returns the parsed (lossless) answer.
    async call(method, path, body) {
      const text = body === undefined ? '' : typeof body === 'string' ? body : toJSONText(body);
      const out = await api.Call(this.conn, method, path, text);
      return out ? parseJSON(out) : null;
    },
    // enqueue sends a request that creates a task and follows the task.
    // onDone(task) runs when it succeeded.
    async enqueue(method, path, body, label, onDone) {
      const conn = this.conn;
      const r = await this.call(method, path, body);
      const uid = r?.taskUid ?? r?.uid;
      if (conn !== this.conn) { // left meanwhile: task numbers belong to a server
        if (uid != null) this.toast(this.t('task.enqueued', { label, uid }), 'info');
        return r;
      }
      if (uid == null) { onDone?.(r); return r; }
      this.trackTask(uid, label, onDone);
      return r;
    },
    // trackTask follows a task until it ends. quiet skips the "enqueued" toast
    // (imports enqueue many tasks at once).
    trackTask(uid, label, onDone, quiet = false) {
      const conn = this.conn;
      const t = { uid, label, status: 'enqueued', conn };
      this.tracked = this.tracked.concat(t);
      if (!quiet) this.toast(this.t('task.enqueued', { label, uid }), 'info');
      (async () => {
        let wait = 250, failures = 0;
        for (;;) {
          await sleep(wait);
          wait = Math.min(wait * 1.6, 3000);
          if (this.conn !== conn) return;
          let task;
          try {
            task = await this.call('GET', `/tasks/${uid}`);
            failures = 0;
          } catch (e) {
            // Give up after about a minute without an answer; the task list
            // still shows how it ended.
            if (++failures < 20) continue;
            this.tracked = this.tracked.filter((x) => x.uid !== uid);
            this.toast(this.t('task.lost', { label, uid, err: errText(e) }), 'err');
            return;
          }
          if (this.conn !== conn) return;
          const cur = this.tracked.find((x) => x.uid === uid);
          if (cur) cur.status = task.status;
          if (!FINISHED.includes(task.status)) continue;
          this.tracked = this.tracked.filter((x) => x.uid !== uid);
          if (task.status === 'succeeded') {
            this.toast(this.t('task.succeeded', { label, uid }), 'ok');
            try { await onDone?.(task); } catch (e) { /* the view shows its own errors */ }
          } else if (task.status === 'failed') {
            this.toast(this.t('task.failed', { label, uid, err: task.error?.message || '' }), 'err');
          } else this.toast(this.t('task.canceled', { label, uid }), 'info');
          this.refreshServer(true);
          this.onTaskFinished?.(task);
          return;
        }
      })();
    },

    // ---------- Long operations (import, export) ----------
    startOp(id, title) {
      if (!id) return; // the user cancelled the file dialog
      this.openModal('op');
      Object.assign(this.modal, { title, op: { id, done: 0, total: 0, docs: 0, finished: false, error: '', tasks: [] } });
      const ended = this.endedOps[id];
      if (ended) this.onOp(ended, true);
    },
    onOp(p, finished) {
      const op = this.modal.op;
      if (!op || op.id !== p.id) {
        if (!finished) return;
        // A quick operation can end before its dialog opens (see startOp).
        this.endedOps[p.id] = p;
        this.opFinished(p);
        return;
      }
      Object.assign(op, { done: p.done ?? op.done, total: p.total || op.total, docs: p.docs ?? op.docs });
      if (finished) {
        Object.assign(op, { finished: true, error: p.error, canceled: p.canceled, tasks: p.tasks || [], path: p.path });
        if (!this.endedOps[p.id]) this.opFinished(p);
      }
    },
    opFinished(p) {
      for (const uid of p.tasks || []) this.trackTask(uid, this.t('op.importTask'), () => this.onShow?.(true), true);
    },
    get opPct() {
      const op = this.modal.op;
      if (!op) return 0;
      if (op.finished) return 100;
      return op.total > 0 ? Math.min(100, (op.done / op.total) * 100) : 0;
    },
    get opText() {
      const op = this.modal.op;
      if (!op) return '';
      if (op.finished) {
        if (op.canceled) return this.t('op.canceled', { n: fmtNum(op.docs) });
        if (op.error) return this.t('op.failedAfter', { n: fmtNum(op.docs) });
        return op.tasks?.length ? this.t('op.imported', { n: fmtNum(op.docs), t: op.tasks.length }) : this.t('op.exported', { n: fmtNum(op.docs), path: op.path || '' });
      }
      return this.t('op.progress', { n: fmtNum(op.docs) });
    },
    cancelOp() { if (this.modal.op) api.CancelOp(this.modal.op.id); },

    // closeMenu closes the menu called name, if it is the open one. Clicking a
    // menu's button is a click outside every other menu on the page: those must
    // not close the menu that was just opened.
    closeMenu(name) { if (this.menu === name) this.menu = ''; },

    // ---------- Layout ----------
    toggleSide() {
      this.sideCollapsed = !this.sideCollapsed;
      store.set('msm-side', this.sideCollapsed ? 'collapsed' : '');
    },
    startDrag(which, ev) {
      const el = this.$refs[which];
      if (!el || ev.button !== 0 || this.drag) return;
      const startX = ev.clientX, startW = el.getBoundingClientRect().width;
      this.drag = which;
      const move = (e) => {
        if (!(e.buttons & 1)) return up(); // released outside the window
        const dx = e.clientX - startX;
        this.widths[which] = clampWidth(which, which === 'detail' ? startW - dx : startW + dx, el.parentElement);
      };
      const up = () => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        this.drag = null;
        saveWidths(this.widths);
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    },
    resetWidth(which) {
      this.widths[which] = null;
      saveWidths(this.widths);
    },

    // ---------- Keyboard ----------
    onKey(ev) {
      const tag = ev.target.tagName;
      const typing = tag === 'TEXTAREA' || tag === 'SELECT' || (tag === 'INPUT' && !['checkbox', 'radio', 'button'].includes(ev.target.type));
      const mod = ev.metaKey || ev.ctrlKey;
      // Keep keyboard focus inside an open dialog (the page behind is covered).
      if (ev.key === 'Tab' && this.modal.type) {
        const box = document.querySelector('.modal');
        const items = box ? [...box.querySelectorAll('button, input, select, textarea, [tabindex]')]
          .filter((el) => !el.disabled && el.tabIndex >= 0 && el.offsetParent !== null) : [];
        if (items.length) {
          const i = items.indexOf(document.activeElement);
          if (i < 0 || (ev.shiftKey && i === 0) || (!ev.shiftKey && i === items.length - 1)) {
            ev.preventDefault();
            items[ev.shiftKey ? items.length - 1 : 0].focus();
          }
        }
        return;
      }
      if (ev.key === 'Escape') {
        if (this.modal.type) { if (this.modal.type !== 'op' || this.modal.op?.finished) this.closeModal(); }
        else if (this.menu) this.menu = '';
        else this.onEscape?.();
        return;
      }
      // Enter confirms simple dialogs (forms submit themselves).
      if (ev.key === 'Enter' && ['hostKey', 'connDelete', 'confirm'].includes(this.modal.type) && !['TEXTAREA', 'BUTTON'].includes(tag)) {
        ev.preventDefault(); this.confirmModal(); return;
      }
      if (mod && ev.key === 'Enter' && this.modal.type && this.modal.form) { ev.preventDefault(); this.confirmModal(); return; }
      if (ev.key === 'F5' || (mod && ev.key === 'r')) { ev.preventDefault(); this.refreshAll(); return; }
      // After the typing check: Ctrl+B moves the cursor back in macOS text fields.
      if (!typing && !this.modal.type && mod && (ev.key === 'b' || ev.key === 'B')) { ev.preventDefault(); this.toggleSide(); return; }
      this.onViewKey?.(ev, typing, mod);
    },

    // ---------- Modals ----------
    openModal(type, key = '') {
      if (!type) return;
      document.activeElement?.blur?.(); // so Enter does not re-trigger the button that opened the modal
      this.menu = '';
      this.modal = { ...emptyModal(), type };
      if (Array.isArray(key)) this.modal.items = key.slice();
      else this.modal.key = key;
    },
    closeModal() { this.modal = emptyModal(); },
    // ask opens a confirmation; run() does the work. With typed set, the user
    // has to type that text first (for irreversible changes).
    ask({ title, body, items = [], danger = true, typed = '', ok = '', run }) {
      this.openModal('confirm', items);
      Object.assign(this.modal, { title, value: body, key: typed, danger, ok: ok || this.t('common.ok'), run });
    },
    async confirmModal() {
      const m = this.modal;
      if (m.busy) return;
      if (m.type === 'confirm' && m.key && m.confirmText !== m.key) return;
      m.busy = true; m.error = '';
      const conn = this.conn;
      try {
        switch (m.type) {
          case 'confirm':
            await m.run();
            if (this.modal === m) this.closeModal();
            break;
          case 'hostKey':
            await api.TrustHostKey(conn, m.hostKey.fingerprint);
            this.closeModal();
            await this.connect();
            break;
          case 'conn': {
            this.fixUrl();
            if (!this.checkConn()) return;
            const st = await api.SaveConnection(m.key, m.form);
            const name = m.form.name.trim();
            this.closeModal();
            if (m.key && m.key === this.conn) this.conn = name; // follow a rename
            await this.applyState(st);
            // Open a new connection; editing another one does not leave this page.
            if (!m.key) await this.selectConn(name);
            this.toast(this.t('conn.saved'), 'ok');
            break;
          }
          case 'connDelete': {
            const st = await api.DeleteConnection(m.key);
            this.closeModal();
            if (this.conn === m.key) this.conn = '';
            await this.applyState(st);
            this.toast(this.t('conn.deleted'), 'ok');
            break;
          }
          default:
            if (this.submitModal) await this.submitModal(m);
            else this.closeModal();
        }
      } catch (e) {
        if (this.modal === m) m.error = errText(e);
        else this.toast(errText(e), 'err');
      } finally {
        m.busy = false;
      }
    },

    // ---------- Helpers ----------
    toast(text, kind = 'info') {
      const id = ++this.toastSeq;
      this.toasts = this.toasts.concat({ id, text, kind }).slice(-4);
      setTimeout(() => { this.toasts = this.toasts.filter((x) => x.id !== id); }, kind === 'err' ? 9000 : 3500);
    },
    async copy(text) {
      try { await api.CopyText(String(text ?? '')); this.toast(this.t('toast.copied'), 'ok'); } catch (e) { this.toast(errText(e), 'err'); }
    },
    async saveText(name, text) {
      try {
        const p = await api.SaveText(name, text);
        if (p) this.toast(this.t('toast.saved', { path: p }), 'ok');
      } catch (e) { this.toast(errText(e), 'err'); }
    },
    // fmtTime shows an RFC 3339 time in local time; short drops the date when it is today.
    fmtTime(s, short = false) {
      if (!s) return '';
      const d = new Date(s);
      if (Number.isNaN(d.getTime())) return String(s);
      const today = new Date().toDateString() === d.toDateString();
      const opt = { hour12: false };
      if (short && today) return d.toLocaleTimeString(this.lang, opt);
      return d.toLocaleString(this.lang, opt);
    },
    // fmtISODur turns "PT1.234S" style durations into "1.23s".
    fmtISODur(s) {
      if (!s) return '';
      const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/.exec(s);
      if (!m) return s;
      const sec = (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0);
      if (sec < 1) return Math.round(sec * 1000) + ' ms';
      if (sec < 60) return sec.toFixed(sec < 10 ? 2 : 1) + 's';
      return fmtDur(sec);
    },
  };
}

document.addEventListener('alpine:init', () => {
  Alpine.data('msm', () => mix(coreView(), mainViews()));
});
