// Views of one index: documents, search, settings and statistics, plus the
// index actions (create, rename, swap, delete). Mixed into the component by app.js.

const DOC_PAGE_SIZES = [20, 50, 100, 200];
// Highlight markers for search results: control characters cannot occur in
// escaped HTML, so the hits can be escaped first and marked up afterwards.
const HL_PRE = '\u0001', HL_POST = '\u0002';
// Settings edited as one entry per line (when all entries are strings).
const LINE_SETTINGS = ['searchableAttributes', 'displayedAttributes', 'filterableAttributes', 'sortableAttributes',
  'rankingRules', 'stopWords', 'separatorTokens', 'nonSeparatorTokens', 'dictionary'];
// The usual order of the settings; unknown (newer) ones follow.
const SETTING_ORDER = ['displayedAttributes', 'searchableAttributes', 'filterableAttributes', 'sortableAttributes',
  'rankingRules', 'distinctAttribute', 'typoTolerance', 'synonyms', 'stopWords', 'faceting', 'pagination',
  'proximityPrecision', 'searchCutoffMs', 'facetSearch', 'prefixSearch', 'localizedAttributes', 'separatorTokens',
  'nonSeparatorTokens', 'dictionary', 'embedders', 'chat', 'foreignKeys', 'wordPosition'];
// Fields that Meilisearch adds to search hits (not part of the documents).
const SEARCH_EXTRAS = ['_formatted', '_rankingScore', '_rankingScoreDetails', '_matchesPosition', '_federation', '_geoDistance', '_semanticScore', '_performanceDetails'];
const DEFAULT_RANKING = ['words', 'typo', 'proximity', 'attribute', 'sort', 'exactness'];

const kebab = (s) => s.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
// splitList splits "a, b" lists; commas inside parentheses stay
// (sort by _geoPoint(48.8, 2.3):asc).
function splitList(s) {
  const out = [];
  let depth = 0, cur = '';
  for (const c of String(s || '')) {
    if (c === '(') depth++;
    if (c === ')') depth = Math.max(0, depth - 1);
    if (c === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

function emptyDocs() {
  return { items: [], total: 0, offset: 0, limit: Number(store.get('msm-doc-limit')) || 20, filter: '', sort: '', fields: '',
    loading: false, error: '', seq: 0, selected: [], loaded: false };
}
function emptySearch() {
  return { q: '', filter: '', sort: '', facets: '', limit: 20, offset: 0, matchingStrategy: 'last', searchOn: '',
    embedder: '', semanticRatio: 0.5, showScore: true, showDetails: false, extra: '', live: true,
    result: null, error: '', loading: false, seq: 0, showRequest: false, facetQ: {}, facetHits: {}, similarOf: '' };
}
function emptySettings() {
  return { orig: null, drafts: {}, key: '', loading: false, error: '', whole: false, wholeText: '', wholeStart: '', wholeError: '' };
}
function emptyDetail() {
  return { kind: '', title: '', doc: null, task: null, raw: '', loading: false, error: '' };
}

function indexViews() {
  return {
    docs: emptyDocs(),
    search: emptySearch(),
    sets: emptySettings(),
    istats: null, istatsError: '', embeddersSeen: null,
    detail: emptyDetail(),
    docPageSizes: DOC_PAGE_SIZES,

    resetIndexView() {
      this.docs = emptyDocs(); this.search = emptySearch(); this.sets = emptySettings();
      this.istats = null; this.istatsError = ''; this.detail = emptyDetail(); this.embeddersSeen = null;
    },
    indexShow(force) {
      if (!this.index) return;
      if (this.tab === 'documents' && (force || !this.docs.loaded)) this.loadDocs();
      if (this.tab === 'search' && (force || !this.search.result)) this.runSearch();
      if (this.tab === 'search' && (force || !this.embeddersSeen)) this.loadEmbedders();
      // Refreshing keeps settings that are being edited.
      if (this.tab === 'settings' && ((force && !this.unsavedSettings) || !this.sets.orig)) this.loadSettings({}); // {}: nor those changed meanwhile
      if (this.tab === 'stats') this.loadIndexStats();
    },
    get ipath() { return '/indexes/' + enc(this.index); },
    get pk() { return this.indexInfo?.primaryKey || ''; },
    docId(d) { return d && this.pk && d[this.pk] != null ? String(d[this.pk]) : ''; },

    // ---------- Index actions ----------
    openCreateIndex() {
      this.openModal('createIndex');
      this.modal.form = { uid: '', primaryKey: '' };
    },
    openRenameIndex() {
      this.openModal('renameIndex');
      this.modal.form = { uid: this.index, primaryKey: this.pk };
    },
    openSwap() {
      this.openModal('swap');
      this.modal.form = { other: '' };
    },
    askDeleteIndex() {
      const uid = this.index;
      this.ask({
        title: this.t('idx.deleteTitle', { uid }), body: this.t('idx.deleteBody', { n: fmtNum(this.indexInfo?.docs ?? 0) }),
        typed: uid, ok: this.t('idx.delete'),
        run: () => this.enqueue('DELETE', '/indexes/' + enc(uid), undefined, this.t('idx.deleteTask', { uid }), () => {
          if (this.index === uid) this.go('overview');
        }),
      });
    },
    askClearDocs() {
      const uid = this.index;
      this.ask({
        title: this.t('docs.clearTitle', { uid }), body: this.t('docs.clearBody', { n: fmtNum(this.indexInfo?.docs ?? 0) }),
        typed: uid, ok: this.t('docs.clear'),
        run: () => this.enqueue('DELETE', '/indexes/' + enc(uid) + '/documents', undefined, this.t('docs.clearTask', { uid }), () => this.afterDocsChange()),
      });
    },
    askCompact() {
      const uid = this.index;
      this.ask({
        title: this.t('idx.compactTitle', { uid }), body: this.t('idx.compactBody'), danger: false, ok: this.t('idx.compact'),
        run: () => this.enqueue('POST', '/indexes/' + enc(uid) + '/compact', undefined, this.t('idx.compactTask', { uid })),
      });
    },
    async submitIndexModal(m) {
      const f = m.form;
      if (m.type === 'createIndex') {
        const body = { uid: f.uid.trim() };
        if (f.primaryKey.trim()) body.primaryKey = f.primaryKey.trim();
        await this.enqueue('POST', '/indexes', body, this.t('idx.createTask', { uid: body.uid }), async () => {
          await this.refreshServer(true);
          // Show it, unless settings are being edited on another index.
          if (!this.unsavedSettings) this.go('index', body.uid);
        });
        this.closeModal();
        return true;
      }
      if (m.type === 'renameIndex') {
        const body = {};
        const uid = f.uid.trim();
        if (uid && uid !== this.index) body.uid = uid;
        if (f.primaryKey.trim() !== this.pk) body.primaryKey = f.primaryKey.trim() || null;
        if (!Object.keys(body).length) { this.closeModal(); return true; }
        const old = this.index;
        await this.enqueue('PATCH', '/indexes/' + enc(old), body, this.t('idx.updateTask', { uid: old }), async () => {
          await this.refreshServer(true);
          if (!body.uid || this.index !== old) return;
          if (this.unsavedSettings) this.index = body.uid; // keep the settings being edited
          else this.go('index', body.uid);
        });
        this.closeModal();
        return true;
      }
      if (m.type === 'swap') {
        const pair = { indexes: [this.index, f.other] };
        await this.enqueue('POST', '/swap-indexes', [pair], this.t('idx.swapTask', { a: this.index, b: f.other }), () => this.onShow(true));
        this.closeModal();
        return true;
      }
      return false;
    },

    // ---------- Documents ----------
    async loadDocs(keepSelection = false) {
      const d = this.docs;
      const seq = ++d.seq;
      const uid = this.index;
      d.loading = true; d.error = '';
      if (!keepSelection) d.selected = [];
      const body = { offset: d.offset, limit: d.limit };
      if (d.filter.trim()) body.filter = d.filter.trim();
      if (d.sort.trim()) body.sort = splitList(d.sort);
      if (d.fields.trim()) body.fields = splitList(d.fields);
      try {
        const r = await this.call('POST', this.ipath + '/documents/fetch', body);
        if (seq !== d.seq || uid !== this.index) return;
        d.items = r.results; d.total = r.total; d.loaded = true;
      } catch (e) {
        if (seq !== d.seq) return;
        d.error = errText(e); d.items = []; d.loaded = true;
      } finally {
        if (seq === d.seq) d.loading = false;
      }
    },
    docsSearch() { this.docs.offset = 0; this.loadDocs(); },
    docsPage(dir) {
      const d = this.docs;
      d.offset = Math.max(0, Math.min(d.offset + dir * d.limit, Math.max(0, d.total - 1)));
      this.loadDocs();
    },
    setDocLimit(n) { this.docs.limit = n; this.docs.offset = 0; store.set('msm-doc-limit', String(n)); this.loadDocs(); },
    // Columns: the primary key, then the fields in the order they first appear.
    get docColumns() {
      const cols = [];
      const seen = new Set();
      const add = (k) => { if (!seen.has(k)) { seen.add(k); cols.push(k); } };
      if (this.pk) add(this.pk);
      for (const doc of this.docs.items) for (const k of Object.keys(doc)) if (k !== '_vectors') add(k);
      return cols.slice(0, 24);
    },
    get docRange() {
      const d = this.docs;
      if (!d.total) return '0';
      return `${fmtNum(d.offset + 1)}–${fmtNum(Math.min(d.offset + d.items.length, d.total))}`;
    },
    isDocSel(d) { return this.docs.selected.includes(this.docId(d)); },
    toggleDoc(d) {
      const id = this.docId(d);
      if (!id) return;
      const s = this.docs.selected;
      this.docs.selected = s.includes(id) ? s.filter((x) => x !== id) : s.concat(id);
    },
    get allDocsChecked() { return this.docs.items.length > 0 && this.docs.items.every((x) => this.isDocSel(x)); },
    toggleAllDocs(on) { this.docs.selected = on ? this.docs.items.map((x) => this.docId(x)).filter(Boolean) : []; },
    // showDoc opens a document in the side panel. Search hits carry extras
    // (_formatted with highlight markers, _rankingScore, …): they are left out,
    // and the stored document is loaded.
    showDoc(doc) {
      const extras = Object.keys(doc).filter((k) => SEARCH_EXTRAS.includes(k));
      let raw = rawOf(doc);
      if (extras.length) {
        const o = parseJSON(raw);
        for (const k of extras) delete o[k];
        raw = toJSONText(o);
      }
      this.detail = { ...emptyDetail(), kind: 'doc', title: this.docId(doc) || this.t('docs.doc'), doc, raw: prettyText(raw) };
      if (extras.length) this.reloadDoc();
    },
    async reloadDoc() {
      // Keep the panel, not the ID: another page may be shown when the answer comes.
      const d = this.detail;
      const id = this.docId(d.doc);
      if (!id) return;
      d.loading = true; d.error = '';
      try {
        const doc = await this.call('GET', this.ipath + '/documents/' + enc(id));
        d.doc = doc; d.raw = prettyText(rawOf(doc));
      } catch (e) { d.error = errText(e); } finally { d.loading = false; }
    },
    closeDetail() { this.detail = emptyDetail(); },
    afterDocsChange() {
      if (this.view !== 'index') return;
      if (this.tab === 'documents') this.loadDocs(true);
      if (this.tab === 'search') this.runSearch();
      if (this.detail.kind === 'doc') this.reloadDoc();
    },
    // openDocEditor opens the document editor. mode: add (new documents), edit
    // (one document), copy (a new document from this one). Edit and copy start
    // from the stored document, not from the list or a search hit: those may
    // lack fields (fields filter) or carry search extras (_formatted, …).
    // When displayedAttributes hides fields, an edit cannot see them, so it is
    // saved as a partial update (PUT) that keeps the hidden fields.
    async openDocEditor(mode, doc) {
      const still = this.stay();
      let text = '', partial = false;
      if (mode === 'add') text = this.pk ? `{\n  "${this.pk}": ""\n}` : '{\n  "id": ""\n}';
      else {
        const id = this.docId(doc);
        let full = doc;
        try {
          if (id) full = await this.call('GET', this.ipath + '/documents/' + enc(id));
          const shown = await this.call('GET', this.ipath + '/settings/displayed-attributes');
          partial = !(Array.isArray(shown) && shown.length === 1 && shown[0] === '*');
        } catch (e) {
          if (full === doc) { this.toast(errText(e), 'err'); return; }
          partial = true; // the key may not read settings: be safe
        }
        if (!still()) return;
        if (mode === 'edit') text = prettyText(rawOf(full));
        else {
          const o = parseJSON(rawOf(full));
          if (this.pk) delete o[this.pk];
          text = toJSONText(o, 2);
        }
      }
      this.openModal('docEdit', mode === 'edit' ? this.docId(doc) : '');
      this.modal.form = { mode, text, update: false, primaryKey: '', partial: mode === 'edit' && partial };
    },

    formatDoc() {
      const m = this.modal;
      try { parseJSON(m.form.text); m.form.text = prettyText(m.form.text); m.error = ''; } catch (e) { m.error = this.t('docs.badJson', { err: e.message }); }
    },
    async submitDocModal(m) {
      const f = m.form;
      let v;
      try { v = parseJSON(f.text); } catch (e) { m.error = this.t('docs.badJson', { err: e.message }); return true; }
      const docs = Array.isArray(v) ? v : [v];
      if (!docs.length || docs.some((d) => !d || typeof d !== 'object' || Array.isArray(d))) { m.error = this.t('docs.notObjects'); return true; }
      if (f.mode === 'edit' && this.pk && String(docs[0][this.pk] ?? '') !== m.key) { m.error = this.t('docs.pkChanged', { pk: this.pk }); return true; }
      let path = this.ipath + '/documents';
      if (f.primaryKey.trim() && !this.pk) path += '?primaryKey=' + enc(f.primaryKey.trim());
      const method = (f.update && f.mode !== 'edit') || f.partial ? 'PUT' : 'POST';
      const label = f.mode === 'edit' ? this.t('docs.editTask', { id: m.key }) : this.t('docs.addTask', { n: docs.length });
      // Send the text as typed when it is a list: numbers keep their digits.
      const body = Array.isArray(v) ? f.text : '[' + f.text + ']';
      await this.enqueue(method, path, body, label, () => { this.refreshServer(true); this.afterDocsChange(); });
      this.closeModal();
      return true;
    },
    askDeleteDocs(ids) {
      const uid = this.index;
      this.ask({
        title: this.t('docs.deleteTitle', { n: ids.length }), body: this.t('docs.deleteBody'), items: ids, ok: this.t('docs.delete'),
        run: async () => {
          const label = this.t('docs.deleteTask', { n: ids.length });
          const done = () => { if (this.index !== uid) return; this.docs.selected = []; if (ids.includes(this.docId(this.detail.doc))) this.closeDetail(); this.afterDocsChange(); };
          if (ids.length === 1) await this.enqueue('DELETE', '/indexes/' + enc(uid) + '/documents/' + enc(ids[0]), undefined, label, done);
          else await this.enqueue('POST', '/indexes/' + enc(uid) + '/documents/delete-batch', this.idList(ids), label, done);
        },
      });
    },
    // idList writes document IDs as JSON, keeping numeric IDs numeric.
    idList(ids) {
      const byId = new Map(this.docs.items.map((d) => [this.docId(d), d[this.pk]]));
      return '[' + ids.map((id) => {
        const v = byId.get(id);
        return typeof v === 'number' || v instanceof BigNum ? String(v) : JSON.stringify(id);
      }).join(',') + ']';
    },
    async askDeleteByFilter() {
      const filter = this.docs.filter.trim();
      if (!filter) { this.toast(this.t('docs.needFilter'), 'err'); return; }
      const still = this.stay();
      let n = '?';
      try { n = fmtNum((await this.call('POST', this.ipath + '/documents/fetch', { filter, limit: 1 })).total); } catch (e) { this.toast(errText(e), 'err'); return; }
      if (!still()) return; // the number belongs to another index
      const uid = this.index;
      this.ask({
        title: this.t('docs.deleteFilterTitle'), body: this.t('docs.deleteFilterBody', { n, filter }), ok: this.t('docs.delete'),
        run: () => this.enqueue('POST', '/indexes/' + enc(uid) + '/documents/delete', { filter }, this.t('docs.deleteFilterTask', { filter }), () => this.afterDocsChange()),
      });
    },
    openEditByFunction() {
      this.openModal('editFn');
      this.modal.form = { filter: this.docs.filter, fn: 'doc.title = doc.title.to_upper()', context: '' };
    },
    async submitEditFn(m) {
      const f = m.form;
      const body = { function: f.fn };
      if (f.filter.trim()) body.filter = f.filter.trim();
      if (f.context.trim()) {
        try { body.context = parseJSON(f.context); } catch (e) { m.error = this.t('docs.badJson', { err: e.message }); return; }
      }
      await this.enqueue('POST', this.ipath + '/documents/edit', body, this.t('docs.editFnTask'), () => this.afterDocsChange());
      this.closeModal();
    },
    async importDocs() {
      try {
        const file = await api.PickImportFile();
        if (!file) return;
        this.openModal('import');
        this.modal.form = { ...file, update: false, primaryKey: '', csvDelimiter: '', chunkMb: 20 };
      } catch (e) { this.toast(errText(e), 'err'); }
    },
    async submitImport(m) {
      const f = m.form;
      const id = await api.ImportDocuments(this.conn, this.index, { path: f.path, format: f.format, update: f.update, primaryKey: f.primaryKey.trim(), csvDelimiter: f.csvDelimiter, chunkMb: Number(f.chunkMb) || 20 });
      this.startOp(id, this.t('op.import', { name: f.name, uid: this.index }));
    },
    openExport() {
      this.openModal('export');
      this.modal.form = { filter: this.docs.filter, fields: this.docs.fields, format: 'ndjson' };
    },
    async submitExport(m) {
      const f = m.form;
      const id = await api.ExportDocuments(this.conn, this.index, { filter: f.filter.trim(), fields: splitList(f.fields), format: f.format });
      if (!id) { this.closeModal(); return; }
      this.startOp(id, this.t('op.export', { uid: this.index }));
    },

    // ---------- Search ----------
    searchBody(forDisplay = false) {
      const s = this.search;
      const b = { q: s.q, limit: Number(s.limit) || 20, offset: Number(s.offset) || 0 };
      if (s.filter.trim()) b.filter = s.filter.trim();
      if (s.sort.trim()) b.sort = splitList(s.sort);
      if (s.facets.trim()) b.facets = splitList(s.facets);
      if (s.matchingStrategy !== 'last') b.matchingStrategy = s.matchingStrategy;
      if (s.searchOn.trim()) b.attributesToSearchOn = splitList(s.searchOn);
      if (s.embedder) b.hybrid = { embedder: s.embedder, semanticRatio: Number(s.semanticRatio) };
      if (s.showScore) b.showRankingScore = true;
      if (s.showDetails) b.showRankingScoreDetails = true;
      if (!forDisplay) Object.assign(b, { attributesToHighlight: ['*'], highlightPreTag: HL_PRE, highlightPostTag: HL_POST });
      return b;
    },
    // The request with the extra JSON merged in (extra wins).
    searchRequest(forDisplay = false) {
      const b = this.searchBody(forDisplay);
      const x = this.search.extra.trim();
      if (x) {
        const o = parseJSON(x);
        if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error(this.t('search.extraObject'));
        Object.assign(b, o);
      }
      return b;
    },
    get searchRequestText() {
      try { return toJSONText(this.searchRequest(true), 2); } catch (e) { return e.message; }
    },
    searchSoon() {
      if (!this.search.live) return;
      clearTimeout(this._searchTimer);
      this._searchTimer = setTimeout(() => { this.search.offset = 0; this.runSearch(); }, 220);
    },
    async runSearch() {
      const s = this.search;
      const seq = ++s.seq;
      let body;
      try { body = this.searchRequest(); } catch (e) { s.error = e.message; return; }
      s.loading = true; s.error = ''; s.similarOf = '';
      try {
        const r = await this.call('POST', this.ipath + '/search', body);
        if (seq !== s.seq) return;
        s.result = r;
      } catch (e) {
        if (seq === s.seq) { s.error = errText(e); s.result = null; }
      } finally {
        if (seq === s.seq) s.loading = false;
      }
    },
    searchPage(dir) {
      const s = this.search;
      s.offset = Math.max(0, (Number(s.offset) || 0) + dir * (Number(s.limit) || 20));
      this.runSearch();
    },
    get searchTotal() {
      const r = this.search.result;
      if (!r) return '';
      if (r.totalHits != null) return fmtNum(r.totalHits);
      return '≈' + fmtNum(r.estimatedTotalHits ?? 0);
    },
    // hitFields lists the fields of a hit with highlighted HTML values.
    hitFields(hit) {
      const f = hit._formatted || hit;
      return Object.keys(hit).filter((k) => !k.startsWith('_')).slice(0, 12).map((k) => {
        const v = f[k] !== undefined ? f[k] : hit[k];
        let html = escapeHtml(preview(v, 300));
        // Strings carry the markers as they are; inside arrays and objects they
        // come out JSON-escaped.
        for (const [pre, post] of [[HL_PRE, HL_POST], ['\\u0001', '\\u0002']]) html = html.split(pre).join('<mark>').split(post).join('</mark>');
        return { k, html };
      });
    },
    hitTitle(hit) { return this.docId(hit) || ''; },
    get facetGroups() {
      const fd = this.search.result?.facetDistribution || {};
      const stats = this.search.result?.facetStats || {};
      return Object.keys(fd).map((attr) => ({
        attr,
        values: Object.entries(fd[attr]).sort((a, b) => b[1] - a[1]).slice(0, 30),
        stats: stats[attr],
      }));
    },
    addFacetFilter(attr, value) {
      const s = this.search;
      const cond = `${attr} = ${JSON.stringify(String(value))}`;
      s.filter = s.filter.trim() ? `(${s.filter.trim()}) AND ${cond}` : cond;
      s.offset = 0;
      this.runSearch();
    },
    async facetSearch(attr) {
      const s = this.search;
      try {
        const body = { facetName: attr, facetQuery: s.facetQ[attr] || '' };
        if (s.q) body.q = s.q;
        if (s.filter.trim()) body.filter = s.filter.trim();
        const r = await this.call('POST', this.ipath + '/facet-search', body);
        s.facetHits = { ...s.facetHits, [attr]: r.facetHits };
      } catch (e) { this.toast(errText(e), 'err'); }
    },
    get embedderNames() { return Object.keys(this.sets.orig?.embedders || this.embeddersSeen || {}); },
    async loadEmbedders() {
      const still = this.stay();
      let seen = {};
      try { seen = await this.call('GET', this.ipath + '/settings/embedders') || {}; } catch (e) { /* the key may not read settings */ }
      if (still()) this.embeddersSeen = seen;
    },
    async findSimilar(doc) {
      const names = this.embedderNames;
      if (!names.length) { this.toast(this.t('search.noEmbedder'), 'err'); return; }
      const s = this.search;
      s.embedder = s.embedder || names[0];
      this.tab = 'search';
      const seq = ++s.seq; // a search still running must not replace the result
      s.loading = true; s.error = '';
      try {
        const id = doc[this.pk];
        const body = { id, embedder: s.embedder, limit: Number(s.limit) || 20, showRankingScore: true };
        const r = await this.call('POST', this.ipath + '/similar', body);
        if (seq !== s.seq) return;
        s.result = r;
        s.similarOf = String(id);
      } catch (e) {
        if (seq === s.seq) { s.error = errText(e); s.result = null; }
      } finally {
        if (seq === s.seq) s.loading = false;
      }
    },
    copySearchCurl() { this.copy(this.curlFor('POST', this.ipath + '/search', this.searchRequestText)); },

    // ---------- Settings ----------
    // settled lists the settings whose drafts are done with, as { name: value }
    // (undefined: whatever the draft holds); other changed drafts are kept.
    // Without it every draft is replaced.
    async loadSettings(settled = null) {
      const st = this.sets;
      const uid = this.index;
      st.loading = true; st.error = '';
      try {
        const r = await this.call('GET', this.ipath + '/settings');
        if (st !== this.sets || uid !== this.index) return;
        const kept = settled ? this.changedSettings.filter((k) => k in r && !this.isSettled(k, settled)) : [];
        const old = st.drafts;
        st.orig = r;
        st.drafts = {};
        for (const k of Object.keys(r)) st.drafts[k] = kept.includes(k) ? old[k] : this.draftOf(k, r[k]);
        if (!st.key || !(st.key in r)) st.key = this.settingKeys[0] || '';
        if (!settled) st.whole = false;
      } catch (e) { st.error = errText(e); } finally { st.loading = false; }
    },
    isSettled(k, settled) {
      if (!(k in settled)) return false;
      if (settled[k] === undefined) return true;
      try { return sameJSON(this.settingValue(k), settled[k]); } catch (e) { return false; } // edited again
    },
    // settingsDone reloads the settings of uid after a task changed them.
    settingsDone(uid, settled) { if (this.index === uid) this.loadSettings(settled); },
    get settingKeys() {
      const keys = Object.keys(this.sets.orig || {});
      return SETTING_ORDER.filter((k) => keys.includes(k)).concat(keys.filter((k) => !SETTING_ORDER.includes(k)));
    },
    // The editor used for a setting value.
    editorKind(k, v) {
      if (LINE_SETTINGS.includes(k) && Array.isArray(v) && v.every((x) => typeof x === 'string')) return 'lines';
      if (k === 'distinctAttribute') return 'text';
      if (k === 'searchCutoffMs') return 'number';
      if (k === 'proximityPrecision' || k === 'prefixSearch') return 'select';
      if (k === 'facetSearch') return 'bool';
      return 'json';
    },
    draftOf(k, v) {
      const kind = this.editorKind(k, v);
      let text;
      if (kind === 'lines') text = v.join('\n');
      else if (kind === 'text' || kind === 'number') text = v == null ? '' : String(v);
      else if (kind === 'select' || kind === 'bool') text = v;
      else text = prettyText(rawOf(v));
      return { kind, text, error: '' };
    },
    // settingValue turns a draft back into a setting value (throws on bad input).
    // (Not named valueOf: Alpine would find Object.prototype.valueOf first.)
    settingValue(k) {
      const d = this.sets.drafts[k];
      switch (d.kind) {
        case 'lines': return d.text.split('\n').map((x) => x.trim()).filter(Boolean);
        case 'text': return d.text.trim() === '' ? null : d.text.trim();
        case 'number': {
          if (String(d.text).trim() === '') return null;
          const n = Number(d.text);
          if (!Number.isInteger(n) || n < 0) throw new Error(this.t('set.badNumber'));
          return n;
        }
        case 'select': case 'bool': return d.text;
      }
      return parseJSON(d.text);
    },
    get settingError() {
      const k = this.sets.key;
      if (!k || !this.sets.drafts[k]) return '';
      try { this.settingValue(k); return ''; } catch (e) { return this.t('set.invalid', { err: e.message }); }
    },
    settingChanged(k) {
      try { return !sameJSON(this.settingValue(k), this.sets.orig[k]); } catch (e) { return true; }
    },
    // The whole JSON was edited but not applied to the settings yet.
    get wholeEdited() { return this.sets.whole && this.sets.wholeText !== this.sets.wholeStart; },
    // unsavedSettings is the number of changes that leaving the page would lose.
    get unsavedSettings() { return this.changedSettings.length || (this.wholeEdited ? 1 : 0); },
    reloadSettings() { this.confirmLoss(this.unsavedSettings, () => this.loadSettings()); },
    toggleWhole() {
      if (!this.sets.whole) this.openWholeSettings();
      else this.confirmLoss(this.wholeEdited ? 1 : 0, () => { this.sets.whole = false; });
    },
    get changedSettings() { return this.settingKeys.filter((k) => this.sets.drafts[k] && this.settingChanged(k)); },
    settingOptions(k) {
      if (k === 'proximityPrecision') return ['byWord', 'byAttribute'];
      if (k === 'prefixSearch') return ['indexingTime', 'disabled'];
      return [];
    },
    revertSetting(k) { this.sets.drafts[k] = this.draftOf(k, this.sets.orig[k]); },
    switchToJson(k) {
      let v;
      try { v = this.settingValue(k); } catch (e) { return; }
      this.sets.drafts[k] = { kind: 'json', text: toJSONText(v, 2), error: '' };
    },
    resetSettingDefault(k) {
      const uid = this.index;
      this.ask({
        title: this.t('set.resetTitle', { k }), body: this.t(k === 'embedders' ? 'set.resetEmbeddersBody' : 'set.resetBody'), danger: k === 'embedders', ok: this.t('set.reset'),
        run: () => this.enqueue('DELETE', '/indexes/' + enc(uid) + '/settings/' + kebab(k), undefined, this.t('set.resetTask', { k, uid }), () => this.settingsDone(uid, { [k]: undefined })),
      });
    },
    askResetAllSettings() {
      const uid = this.index;
      this.ask({
        title: this.t('set.resetAllTitle', { uid }), body: this.t('set.resetAllBody'), typed: uid, ok: this.t('set.reset'),
        run: () => this.enqueue('DELETE', '/indexes/' + enc(uid) + '/settings', undefined, this.t('set.resetAllTask', { uid }), () => this.settingsDone(uid, null)),
      });
    },
    // settingsPatch builds the PATCH body from the changed settings. Embedders
    // are sent field by field: Meilisearch hides their API keys, and sending the
    // hidden value back would replace the stored key.
    settingsPatch() {
      const patch = {};
      for (const k of this.changedSettings) {
        const v = this.settingValue(k);
        if (k === 'embedders' && v && typeof v === 'object') patch[k] = this.embeddersDiff(this.sets.orig[k] || {}, v);
        else patch[k] = v;
      }
      return patch;
    },
    embeddersDiff(old, cur) {
      const out = {};
      for (const name of Object.keys(old)) if (!(name in cur)) out[name] = null;
      for (const [name, e] of Object.entries(cur)) {
        const o = old[name];
        if (!o || typeof e !== 'object' || e === null) { out[name] = e; continue; }
        const d = {};
        for (const f of Object.keys(e)) if (!sameJSON(e[f], o[f])) d[f] = e[f];
        for (const f of Object.keys(o)) if (!(f in e)) d[f] = null;
        if (Object.keys(d).length) out[name] = d;
      }
      return out;
    },
    reviewSettings() {
      let patch;
      try { patch = this.settingsPatch(); } catch (e) { this.toast(this.t('set.invalid', { err: e.message }), 'err'); return; }
      const keys = Object.keys(patch);
      if (!keys.length) return;
      this.openModal('settingsSave');
      this.modal.items = keys.map((k) => ({ k, before: prettyText(rawOf(this.sets.orig[k])), after: toJSONText(patch[k], 2) }));
      this.modal.form = { patch, values: Object.fromEntries(keys.map((k) => [k, this.settingValue(k)])) };
    },
    async submitSettings(m) {
      const uid = this.index;
      await this.enqueue('PATCH', '/indexes/' + enc(uid) + '/settings', m.form.patch, this.t('set.saveTask', { uid }), () => this.settingsDone(uid, m.form.values));
      this.closeModal();
    },
    // The whole settings object as one JSON text (to copy, paste or edit at once).
    openWholeSettings() {
      const st = this.sets;
      const o = {};
      for (const k of this.settingKeys) { try { o[k] = this.settingValue(k); } catch (e) { o[k] = st.orig[k]; } }
      st.wholeText = st.wholeStart = toJSONText(o, 2); st.wholeError = ''; st.whole = true;
    },
    applyWholeSettings() {
      const st = this.sets;
      let o;
      try { o = parseJSON(st.wholeText); } catch (e) { st.wholeError = this.t('docs.badJson', { err: e.message }); return; }
      if (!o || typeof o !== 'object' || Array.isArray(o)) { st.wholeError = this.t('search.extraObject'); return; }
      for (const [k, v] of Object.entries(o)) {
        if (!(k in st.orig)) { st.wholeError = this.t('set.unknown', { k }); return; }
        st.drafts[k] = this.draftOf(k, v);
      }
      st.whole = false;
    },

    // ---------- Statistics ----------
    async loadIndexStats() {
      const still = this.stay();
      try {
        const r = await this.call('GET', this.ipath + '/stats');
        if (still()) { this.istats = r; this.istatsError = ''; }
      } catch (e) { if (still()) this.istatsError = errText(e); }
    },
    get fieldRows() {
      const fd = this.istats?.fieldDistribution || {};
      const total = this.istats?.numberOfDocuments || 0;
      return Object.entries(fd).sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ k, n, pct: total ? Math.round((n / total) * 1000) / 10 : 0 }));
    },
  };
}
