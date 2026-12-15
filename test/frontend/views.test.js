// The views: documents, search, settings and statistics of an index
// (views-index.js), and the server pages (views-server.js).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { plain, settle, deferred, element } = require('./harness.js');
const { SETTINGS, open, index } = require('./server.js');

const BIG = '12345678901234567890';
// last is the last request of a route, with its body parsed (as JSON does).
const last = (p, route) => { const r = p.requests(route).at(-1); return r && [r[0], r[1] ? JSON.parse(r[1]) : '']; };
// finish confirms the dialog and lets the task end.
async function finish(p) { await p.ui.confirmModal(); await p.advance(400); }

// ---------- Index actions ----------

test('create, rename, swap, clear, compact and delete an index', async () => {
  const p = await index('documents');
  const { ui } = p;
  ui.openCreateIndex();
  Object.assign(ui.modal.form, { uid: ' songs ', primaryKey: ' k ' });
  await finish(p);
  assert.deepEqual([last(p, 'POST /indexes')[1], ui.index, ui.modal.type], [{ uid: 'songs', primaryKey: 'k' }, 'songs', '']);

  ui.go('index', 'movies');
  ui.openRenameIndex();
  await finish(p);
  assert.equal(p.requests('PATCH /indexes/movies').length, 0, 'nothing changed');
  p.http['GET /indexes'] = () => ({ results: [{ uid: 'films', primaryKey: 'id' }], total: 1 });
  ui.openRenameIndex();
  Object.assign(ui.modal.form, { uid: 'films', primaryKey: '' });
  await finish(p);
  assert.deepEqual([last(p, 'PATCH /indexes/movies')[1], ui.index], [{ uid: 'films', primaryKey: null }, 'films']);

  ui.openSwap();
  ui.modal.form.other = 'songs';
  await finish(p);
  assert.deepEqual(last(p, 'POST /swap-indexes')[1], [{ indexes: ['films', 'songs'] }]);
  ui.askCompact();
  assert.equal(ui.modal.danger, false);
  await finish(p);
  assert.equal(p.requests('POST /indexes/films/compact').length, 1);
  for (const [ask, route] of [['askClearDocs', 'DELETE /indexes/films/documents'], ['askDeleteIndex', 'DELETE /indexes/films']]) {
    ui[ask]();
    await finish(p);
    assert.equal(p.requests(route).length, 0, 'the name must be typed');
    ui.modal.confirmText = 'films';
    await finish(p);
    assert.equal(p.requests(route).length, 1);
  }
  assert.equal(ui.view, 'overview');
});

test('the delete dialog tells the number of documents although the list is filtered', async () => {
  const { ui } = await index('documents');
  ui.indexFilter = 'songs';
  ui.askDeleteIndex();
  assert.equal(ui.modal.value, ui.t('idx.deleteBody', { n: '1,200' }));
});

test('creating or renaming an index keeps settings that are being edited', async () => {
  const p = await index('settings');
  const { ui } = p;
  ui.sets.drafts.stopWords.text = 'mine';
  ui.openCreateIndex();
  ui.modal.form.uid = 'songs';
  await finish(p);
  assert.deepEqual([ui.index, ui.sets.drafts.stopWords.text], ['movies', 'mine']);
  ui.openRenameIndex();
  ui.modal.form.uid = 'films';
  await finish(p);
  assert.deepEqual([ui.index, ui.sets.drafts.stopWords.text], ['films', 'mine']);
});

// ---------- Documents ----------

test('documents: filter, sort, fields, pages, columns', async () => {
  const p = await index('documents');
  const { ui } = p;
  const route = 'POST /indexes/movies/documents/fetch';
  assert.deepEqual([plain(ui.docColumns), ui.docRange, ui.docs.total], [['id', 'title', 'year'], '1–2', 1200]);
  Object.assign(ui.docs, { filter: ' year > 1 ', sort: 'year:desc, _geoPoint(1, 2):asc', fields: 'id,title', offset: 40 });
  ui.docsSearch();
  await settle();
  assert.deepEqual(last(p, route)[1], { offset: 0, limit: 20, filter: 'year > 1', sort: ['year:desc', '_geoPoint(1, 2):asc'], fields: ['id', 'title'] });
  ui.docsPage(1);
  assert.equal(ui.docs.offset, 20);
  ui.docsPage(-1);
  ui.docsPage(-1);
  assert.equal(ui.docs.offset, 0);
  ui.setDocLimit(50);
  await settle();
  assert.deepEqual([last(p, route)[1].limit, p.storage['msm-doc-limit']], [50, '50']);
  p.http[route] = () => Promise.reject('bad filter');
  await ui.loadDocs();
  assert.deepEqual([ui.docs.error, ui.docs.items.length, ui.docs.loading], ['bad filter', 0, false]);
  ui.docs.total = 0;
  assert.equal(ui.docRange, '0');
});

test('documents: an answer for an earlier request or another index is ignored', async () => {
  const p = await index('documents');
  const { ui } = p;
  const route = 'POST /indexes/movies/documents/fetch';
  for (const end of ['resolve', 'reject']) {
    const slow = deferred();
    p.http[route] = () => slow.promise;
    ui.loadDocs();
    p.http[route] = () => ({ results: [{ id: 1 }], total: 1 });
    await ui.loadDocs();
    slow[end](end === 'resolve' ? { results: [], total: 99 } : 'late');
    await settle();
    assert.deepEqual([ui.docs.total, ui.docs.error, ui.docs.loading], [1, '', false]);
  }
  const slow = deferred();
  p.http[route] = () => slow.promise;
  ui.loadDocs();
  ui.go('index', 'songs');
  slow.resolve({ results: [], total: 99 });
  await settle();
  assert.equal(ui.docs.total, 0);
});

test('selecting and deleting documents keeps numeric IDs exact', async () => {
  const p = await index('documents');
  const { ui } = p;
  ui.toggleAllDocs(true);
  assert.deepEqual([plain(ui.docs.selected), ui.allDocsChecked], [[BIG, '2'], true]);
  ui.askDeleteDocs(ui.docs.selected);
  await finish(p);
  assert.equal(p.requests('POST /indexes/movies/documents/delete-batch')[0][1], `[${BIG},2]`);
  assert.equal(ui.docs.selected.length, 0);
  ui.toggleDoc(ui.docs.items[1]);
  ui.toggleDoc(ui.docs.items[0]);
  ui.toggleDoc(ui.docs.items[0]);
  ui.toggleDoc({ title: 'no id' });
  assert.deepEqual(plain(ui.docs.selected), ['2']);
  ui.showDoc(ui.docs.items[1]);
  ui.askDeleteDocs(['2']);
  await finish(p);
  assert.deepEqual([p.requests('DELETE /indexes/movies/documents/2').length, ui.detail.kind], [1, '']);
  assert.equal(p.run('(u) => u.idList(["a b"])')(ui), '["a b"]');
});

test('a deletion that ends on another index leaves its selection alone', async () => {
  const p = await index('documents');
  const { ui } = p;
  ui.askDeleteDocs(['2']);
  await ui.confirmModal();
  ui.go('index', 'songs');
  ui.docs.selected = ['x'];
  await p.advance(400);
  assert.deepEqual(plain(ui.docs.selected), ['x']);
});

test('deleting by filter tells the number first', async () => {
  const p = await index('documents');
  const { ui } = p;
  await ui.askDeleteByFilter();
  assert.deepEqual([ui.modal.type, p.toasts()], ['', ['err: ' + ui.t('docs.needFilter')]]);
  ui.docs.filter = 'year > 1';
  await ui.askDeleteByFilter();
  assert.equal(ui.modal.value, ui.t('docs.deleteFilterBody', { n: '1,200', filter: 'year > 1' }));
  await finish(p);
  assert.deepEqual(last(p, 'POST /indexes/movies/documents/delete')[1], { filter: 'year > 1' });
  const slow = deferred();
  p.http['POST /indexes/movies/documents/fetch'] = () => slow.promise;
  ui.askDeleteByFilter();
  ui.go('index', 'songs');
  slow.resolve({ total: 5, results: [] });
  await settle();
  assert.equal(ui.modal.type, '', 'the number belongs to another index');
  ui.docs.filter = 'x';
  p.http['POST /indexes/songs/documents/fetch'] = () => Promise.reject('not filterable');
  await ui.askDeleteByFilter();
  assert.equal(p.toasts().at(-1), 'err: not filterable');
});

test('a document opened from a search hit is the stored one', async () => {
  const p = await index('documents', { 'GET /indexes/movies/documents/2': () => `{"id":2,"title":"Two","big":${BIG}}` });
  const { ui } = p;
  ui.showDoc(p.run('parseJSON')('{"id":2,"title":"Two","_formatted":{"title":"<b>"},"_rankingScore":1}'));
  assert.ok(!ui.detail.raw.includes('_formatted'));
  await settle();
  assert.ok(ui.detail.raw.includes(BIG));
  const slow = deferred();
  p.http['GET /indexes/movies/documents/2'] = () => slow.promise;
  ui.reloadDoc();
  ui.showTask({ uid: 5 });
  slow.reject('not found');
  await settle();
  assert.deepEqual([ui.detail.kind, ui.detail.error, ui.detail.loading], ['task', '', false], 'the error belongs to a closed panel');
  ui.closeDetail();
  await ui.reloadDoc();
  assert.equal(ui.detail.loading, false);
});

test('document editor: adding', async () => {
  const p = await index('documents');
  const { ui } = p;
  await ui.openDocEditor('add');
  assert.equal(ui.modal.form.text, '{\n  "id": ""\n}');
  const f = ui.modal.form;
  for (const [text, want] of [['{', null], ['[]', ui.t('docs.notObjects')], ['[1]', ui.t('docs.notObjects')]]) {
    f.text = text;
    await ui.confirmModal();
    assert.ok(want ? ui.modal.error === want : ui.modal.error !== '', text);
  }
  f.text = `{"id":${BIG},"f":1.0}`;
  ui.formatDoc();
  assert.deepEqual([f.text, ui.modal.error], [`{\n  "id": ${BIG},\n  "f": 1.0\n}`, '']);
  await finish(p);
  assert.equal(p.requests('POST /indexes/movies/documents')[0][1], '[' + f.text + ']', 'sent as typed');
  ui.openModal('docEdit');
  ui.modal.form = { text: '{' };
  ui.formatDoc();
  assert.notEqual(ui.modal.error, '');

  ui.go('index', 'songs');
  await ui.openDocEditor('add');
  Object.assign(ui.modal.form, { text: '[{"k":1}]', primaryKey: ' k ', update: true });
  await finish(p);
  assert.deepEqual(last(p, 'PUT /indexes/songs/documents'), ['?primaryKey=k', [{ k: 1 }]]);
});

test('document editor: editing starts from the stored document', async () => {
  const p = await index('documents', {
    'GET /indexes/movies/documents/2': () => `{"id":2,"hidden":${BIG}}`, 'GET /indexes/movies/settings/displayed-attributes': () => ['*'],
  });
  const { ui } = p;
  const doc = ui.docs.items[1];
  await ui.openDocEditor('edit', doc);
  assert.ok(ui.modal.form.text.includes(BIG));
  ui.modal.form.text = '{"id":3}';
  await ui.confirmModal();
  assert.equal(ui.modal.error, ui.t('docs.pkChanged', { pk: 'id' }));
  ui.modal.form.text = '{"id":2}';
  await finish(p);
  assert.equal(p.requests('POST /indexes/movies/documents').length, 1, 'the whole document is replaced');
  p.http['GET /indexes/movies/settings/displayed-attributes'] = () => ['id'];
  await ui.openDocEditor('edit', doc);
  assert.equal(ui.modal.form.partial, true);
  await finish(p);
  assert.equal(p.requests('PUT /indexes/movies/documents').length, 1, 'hidden fields must survive');
  p.http['GET /indexes/movies/settings/displayed-attributes'] = () => Promise.reject('denied');
  await ui.openDocEditor('edit', doc);
  assert.equal(ui.modal.form.partial, true);
  await ui.openDocEditor('copy', doc);
  assert.deepEqual([JSON.parse(ui.modal.form.text).id, ui.modal.key, ui.modal.form.partial], [undefined, '', false]);
  ui.closeModal();
  const slow = deferred();
  p.http['GET /indexes/movies/documents/2'] = () => slow.promise;
  ui.openDocEditor('edit', doc);
  ui.go('index', 'songs');
  slow.resolve('{"id":2}');
  await settle();
  assert.equal(ui.modal.type, '', 'no editor for a document of another index');
  ui.go('index', 'movies');
  p.http['GET /indexes/movies/documents/2'] = () => Promise.reject('gone');
  await ui.openDocEditor('edit', doc);
  assert.deepEqual([ui.modal.type, p.toasts().at(-1)], ['', 'err: gone']);
});

test('editing by function', async () => {
  const p = await index('documents');
  const { ui } = p;
  ui.openEditByFunction();
  ui.modal.form.context = '{';
  await ui.confirmModal();
  assert.ok(ui.modal.error);
  Object.assign(ui.modal.form, { fn: 'doc.x = 1', filter: ' a = 1 ', context: '{"n":1}' });
  await finish(p);
  assert.deepEqual(last(p, 'POST /indexes/movies/documents/edit')[1], { function: 'doc.x = 1', filter: 'a = 1', context: { n: 1 } });
});

test('import and export dialogs', async () => {
  const p = await index('documents', {}, { PickImportFile: () => null });
  const { ui } = p;
  await ui.importDocs();
  assert.equal(ui.modal.type, '', 'cancelled');
  p.backend.PickImportFile = () => Promise.reject('not a file');
  await ui.importDocs();
  assert.deepEqual(p.toasts(), ['err: not a file']);
  p.backend.PickImportFile = () => ({ path: '/d.csv', name: 'd.csv', format: 'csv', size: 9 });
  p.backend.ImportDocuments = () => 'op1';
  await ui.importDocs();
  Object.assign(ui.modal.form, { csvDelimiter: ';', chunkMb: '', primaryKey: ' k ' });
  await ui.confirmModal();
  assert.deepEqual(p.called('ImportDocuments'), [['a', 'movies', { path: '/d.csv', format: 'csv', update: false, primaryKey: 'k', csvDelimiter: ';', chunkMb: 20 }]]);
  ui.closeModal();
  ui.docs.filter = 'x = 1 ';
  ui.docs.fields = 'a, b';
  p.backend.ExportDocuments = () => '';
  ui.openExport();
  await ui.confirmModal();
  assert.equal(ui.modal.type, '', 'cancelled');
  p.backend.ExportDocuments = () => 'op2';
  ui.openExport();
  await ui.confirmModal();
  assert.deepEqual([p.called('ExportDocuments').at(-1), ui.modal.op.id], [['a', 'movies', { filter: 'x = 1', fields: ['a', 'b'], format: 'ndjson' }], 'op2']);
});

// ---------- Search ----------

test('search: the request', async () => {
  const p = await index('search');
  const { ui } = p;
  const route = 'POST /indexes/movies/search';
  const body = last(p, route)[1];
  assert.deepEqual([body.q, body.limit, body.showRankingScore, body.attributesToHighlight], ['', 20, true, ['*']]);
  Object.assign(ui.search, { q: 'x', filter: 'a = 1', sort: 'a:asc', facets: 'genre, year', matchingStrategy: 'all', searchOn: 'title', embedder: 'small', semanticRatio: '0.7', showScore: false, showDetails: true, extra: '{"limit":3}' });
  assert.deepEqual(JSON.parse(ui.searchRequestText), { q: 'x', limit: 3, offset: 0, filter: 'a = 1', sort: ['a:asc'], facets: ['genre', 'year'], matchingStrategy: 'all', attributesToSearchOn: ['title'], hybrid: { embedder: 'small', semanticRatio: 0.7 }, showRankingScoreDetails: true });
  for (const extra of ['[1]', '{']) {
    ui.search.extra = extra;
    await ui.runSearch();
    assert.notEqual(ui.search.error, '');
    assert.equal(ui.searchRequestText, ui.search.error);
  }
  p.backend.CopyText = () => null;
  ui.search.extra = '';
  ui.search.q = "it's";
  ui.copySearchCurl();
  const curl = p.called('CopyText')[0][0];
  assert.ok(curl.includes("it'\\''s") && curl.includes('$MEILI_API_KEY') && curl.startsWith("curl -X POST 'http://h1/indexes/movies/search'"), curl);
});

test('search while typing: one request after a pause, late answers ignored', async () => {
  const p = await index('search');
  const { ui } = p;
  const route = 'POST /indexes/movies/search';
  const n = () => p.requests(route).length;
  const first = n();
  ui.searchPage(1);
  assert.equal(ui.search.offset, 20);
  await settle();
  for (const q of ['t', 'tw', 'two']) { ui.search.q = q; ui.searchSoon(); await p.advance(100); }
  assert.equal(n(), first + 1);
  await p.advance(200);
  assert.deepEqual([n(), last(p, route)[1].q, ui.search.offset], [first + 2, 'two', 0]);
  ui.search.live = false;
  ui.searchSoon();
  await p.advance(500);
  assert.equal(n(), first + 2);
  for (const end of ['resolve', 'reject']) {
    const slow = deferred();
    p.http[route] = () => slow.promise;
    ui.runSearch();
    p.http[route] = () => ({ hits: [], totalHits: 5 });
    await ui.runSearch();
    slow[end](end === 'resolve' ? { hits: [], totalHits: 99 } : 'late');
    await settle();
    assert.deepEqual([ui.searchTotal, ui.search.error, ui.search.loading], ['5', '', false]);
  }
  p.http[route] = () => Promise.reject('bad');
  await ui.runSearch();
  assert.deepEqual([ui.search.error, ui.searchTotal], ['bad', '']);
});

test('search hits are escaped before the marks are put in', async () => {
  const p = await index('search');
  const { ui } = p;
  const hit = { id: 2, title: 'a <b> c', tags: ['x'], _formatted: { title: 'a \u0001<b>\u0002 c', tags: ['\u0001x\u0002'] }, _rankingScore: 1 };
  assert.deepEqual(plain(ui.hitFields(hit)), [{ k: 'id', html: '2' }, { k: 'title', html: 'a <mark>&lt;b&gt;</mark> c' }, { k: 'tags', html: '[&quot;<mark>x</mark>&quot;]' }]);
  assert.equal(ui.hitTitle(hit), '2');
  assert.equal(ui.searchTotal, '≈1');
});

test('facets', async () => {
  const p = await index('search', { 'POST /indexes/movies/facet-search': () => ({ facetHits: [{ value: 'Drama', count: 2 }] }) });
  const { ui } = p;
  ui.search.result = { hits: [], facetDistribution: { genre: { a: 1, b: 5 } }, facetStats: {} };
  assert.deepEqual(plain(ui.facetGroups[0].values), [['b', 5], ['a', 1]]);
  ui.addFacetFilter('genre', 'a "b"');
  ui.addFacetFilter('year', 1999);
  await settle();
  assert.equal(ui.search.filter, '(genre = "a \\"b\\"") AND year = "1999"');
  ui.search.q = 'x';
  ui.search.facetQ.genre = 'dr';
  await ui.facetSearch('genre');
  assert.deepEqual([last(p, 'POST /indexes/movies/facet-search')[1], plain(ui.search.facetHits.genre)], [{ facetName: 'genre', facetQuery: 'dr', q: 'x', filter: ui.search.filter }, [{ value: 'Drama', count: 2 }]]);
  p.http['POST /indexes/movies/facet-search'] = () => Promise.reject('not a facet');
  await ui.facetSearch('genre');
  assert.equal(p.toasts().at(-1), 'err: not a facet');
});

test('similar documents', async () => {
  const p = await index('search', { 'POST /indexes/movies/similar': () => ({ hits: [], estimatedTotalHits: 3 }) });
  const { ui } = p;
  assert.deepEqual(plain(ui.embedderNames), ['small']);
  const slow = deferred();
  p.http['POST /indexes/movies/search'] = () => slow.promise;
  ui.runSearch();
  const doc = p.run('parseJSON')(`{"id":${BIG}}`);
  await ui.findSimilar(doc);
  slow.resolve({ hits: [], estimatedTotalHits: 99 });
  await settle();
  assert.deepEqual([ui.searchTotal, ui.search.similarOf, ui.search.loading], ['≈3', BIG, false], 'the earlier search must not replace it');
  assert.ok(p.requests('POST /indexes/movies/similar')[0][1].includes(BIG));
  p.http['POST /indexes/movies/similar'] = () => Promise.reject('no vector');
  await ui.findSimilar(doc);
  assert.equal(ui.search.error, 'no vector');
  p.http['GET /indexes/songs/settings/embedders'] = () => Promise.reject('denied');
  ui.go('index', 'songs'); // the search tab stays open: its embedders are loaded again
  await settle();
  assert.equal(p.requests('GET /indexes/songs/settings/embedders').length, 1);
  await ui.findSimilar({ id: 1 });
  assert.equal(p.toasts().at(-1), 'err: ' + ui.t('search.noEmbedder'));
});

// ---------- Settings ----------

test('settings: every kind of editor reads and writes its value', async () => {
  const p = await index('settings');
  const { ui } = p;
  const d = ui.sets.drafts;
  assert.deepEqual(Object.fromEntries(Object.entries(plain(d)).map(([k, x]) => [k, x.kind])), {
    stopWords: 'lines', rankingRules: 'lines', filterableAttributes: 'lines', distinctAttribute: 'text', searchCutoffMs: 'number',
    proximityPrecision: 'select', prefixSearch: 'select', facetSearch: 'bool', synonyms: 'json', faceting: 'json', embedders: 'json', somethingNew: 'json',
  });
  assert.equal(ui.settingKeys.at(-1), 'somethingNew', 'settings of newer servers come last');
  assert.deepEqual([ui.changedSettings.length, ui.sets.key], [0, 'filterableAttributes']);
  for (const [k, text, want] of [['stopWords', ' a \n\nb', ['a', 'b']], ['distinctAttribute', ' x ', 'x'], ['distinctAttribute', ' ', null], ['searchCutoffMs', '150', 150], ['searchCutoffMs', '', null], ['facetSearch', false, false], ['synonyms', '{"a":["b"]}', { a: ['b'] }]]) {
    d[k].text = text;
    assert.deepEqual(plain(ui.settingValue(k)), want, k);
  }
  ui.sets.key = 'searchCutoffMs';
  for (const bad of ['1.5', '-1', 'x']) {
    d.searchCutoffMs.text = bad;
    assert.equal(ui.settingError, ui.t('set.invalid', { err: ui.t('set.badNumber') }));
  }
  assert.ok(ui.changedSettings.includes('searchCutoffMs'));
  ui.reviewSettings();
  assert.deepEqual([ui.modal.type, p.toasts().length], ['', 1], 'a setting that is not valid cannot be saved');
  ui.switchToJson('searchCutoffMs');
  assert.equal(d.searchCutoffMs.kind, 'number');
  ui.revertSetting('searchCutoffMs');
  assert.equal(ui.settingError, '');
  ui.switchToJson('stopWords');
  assert.deepEqual([d.stopWords.kind, plain(ui.settingValue('stopWords'))], ['json', ['a', 'b']]);
  assert.deepEqual([ui.settingOptions('proximityPrecision').length, ui.settingOptions('prefixSearch').length, ui.settingOptions('x').length], [2, 2, 0]);
  ui.sets.key = '';
  assert.equal(ui.settingError, '');
});

test('settings: saving sends only the changes, embedders field by field', async () => {
  const p = await index('settings');
  const { ui } = p;
  ui.reviewSettings();
  assert.equal(ui.modal.type, '', 'nothing changed');
  ui.sets.drafts.stopWords.text = 'a';
  ui.sets.drafts.embedders.text = '{"small":{"source":"openAi","apiKey":"XXX","model":"m2"},"new":{"source":"rest"}}';
  ui.reviewSettings();
  assert.deepEqual(plain(ui.modal.items.map((x) => x.k)), ['stopWords', 'embedders']);
  await ui.confirmModal();
  assert.deepEqual(last(p, 'PATCH /indexes/movies/settings')[1], { stopWords: ['a'], embedders: { small: { model: 'm2' }, new: { source: 'rest' } } }, 'the hidden API key must not be sent back');
  const diff = p.run('(u, a, b) => toJSONText(u.embeddersDiff(a, b))');
  assert.equal(diff(ui, { x: { a: 1, b: 2 }, y: {} }, { x: { a: 1 }, z: null }), '{"y":null,"x":{"b":null},"z":null}');
});

test('settings: a finished task keeps what was edited meanwhile', async () => {
  const p = await index('settings');
  const { ui } = p;
  const d = () => ui.sets.drafts;
  d().stopWords.text = 'a';
  ui.reviewSettings();
  p.http['GET /indexes/movies/settings'] = () => ({ ...SETTINGS, stopWords: ['a'], rankingRules: ['sort'] });
  await ui.confirmModal();
  d().filterableAttributes.text = 'mine';
  await p.advance(400);
  assert.deepEqual([plain(ui.changedSettings), d().rankingRules.text, d().filterableAttributes.text], [['filterableAttributes'], 'sort', 'mine']);

  d().stopWords.text = 'b';
  ui.reviewSettings();
  await ui.confirmModal();
  d().stopWords.text = 'b\nc'; // edited again before the task ended
  await p.advance(400);
  assert.equal(d().stopWords.text, 'b\nc');
  d().stopWords.text = 'not saved';
  d().filterableAttributes.text = 'mine'; // the save above sent the first edit
  ui.resetSettingDefault('stopWords');
  await finish(p);
  assert.equal(p.requests('DELETE /indexes/movies/settings/stop-words').length, 1);
  assert.deepEqual([d().stopWords.text, d().filterableAttributes.text], ['a', 'mine']);

  ui.resetSettingDefault('embedders');
  assert.equal(ui.modal.danger, true);
  await ui.confirmModal();
  ui.go('index', 'songs');
  await settle();
  d().stopWords.text = 'of songs';
  await p.advance(400);
  assert.equal(d().stopWords.text, 'of songs', 'a task of another index');
  ui.go('index', 'movies');
  await settle();
  d().stopWords.text = 'x';
  ui.askResetAllSettings();
  ui.modal.confirmText = 'movies';
  await finish(p);
  assert.deepEqual([p.requests('DELETE /indexes/movies/settings').length, ui.changedSettings.length], [1, 0]);
});

test('settings: refreshing keeps drafts; errors; answers for another index', async () => {
  const p = await index('settings');
  const { ui } = p;
  ui.sets.drafts.stopWords.text = 'mine';
  const n = p.requests('GET /indexes/movies/settings').length;
  await ui.refreshAll();
  assert.equal(p.requests('GET /indexes/movies/settings').length, n);
  ui.revertSetting('stopWords');
  await ui.refreshAll();
  await settle();
  assert.equal(p.requests('GET /indexes/movies/settings').length, n + 1);
  p.http['GET /indexes/movies/settings'] = () => Promise.reject('denied');
  await ui.loadSettings();
  assert.deepEqual([ui.sets.error, ui.sets.loading], ['denied', false]);
  const slow = deferred();
  p.http['GET /indexes/movies/settings'] = () => slow.promise;
  ui.loadSettings();
  ui.go('index', 'songs');
  await settle();
  slow.resolve({ stopWords: ['of movies'] });
  await settle();
  assert.equal(ui.sets.drafts.stopWords.text, 'the');
});

test('settings as one JSON text', async () => {
  const p = await index('settings');
  const { ui } = p;
  ui.sets.drafts.stopWords.text = 'a';
  ui.sets.drafts.synonyms.text = '{';
  ui.openWholeSettings();
  assert.deepEqual([JSON.parse(ui.sets.wholeText).stopWords, JSON.parse(ui.sets.wholeText).synonyms], [['a'], {}]);
  for (const [text, want] of [['{', null], ['[]', ui.t('search.extraObject')], ['{"nope":1}', ui.t('set.unknown', { k: 'nope' })]]) {
    ui.sets.wholeText = text;
    ui.applyWholeSettings();
    assert.ok(want ? ui.sets.wholeError === want : ui.sets.wholeError, text);
    assert.equal(ui.sets.whole, true);
  }
  ui.sets.wholeText = '{"stopWords":["z"]}';
  ui.applyWholeSettings();
  assert.deepEqual([ui.sets.whole, ui.sets.drafts.stopWords.text], [false, 'z']);
});

test('the whole JSON being edited is not lost without asking', async () => {
  const p = await index('settings');
  const { ui } = p;
  ui.toggleWhole();
  assert.equal(ui.unsavedSettings, 0);
  ui.toggleWhole();
  assert.deepEqual([ui.sets.whole, ui.modal.type], [false, ''], 'nothing typed, nothing to ask');
  ui.toggleWhole();
  ui.sets.wholeText += ' ';
  await ui.refreshAll();
  await settle();
  assert.equal(ui.wholeEdited, true, 'a refresh keeps it');
  for (const leave of ['toggleWhole', 'reloadSettings']) {
    ui[leave]();
    assert.deepEqual([ui.modal.type, ui.wholeEdited], ['confirm', true], leave);
    ui.closeModal();
  }
  ui.pickIndex('songs');
  assert.deepEqual([ui.modal.type, ui.index], ['confirm', 'movies']);
  ui.closeModal();
  ui.toggleWhole();
  await ui.confirmModal();
  assert.equal(ui.sets.whole, false);
  ui.sets.drafts.stopWords.text = 'x';
  ui.reloadSettings();
  await ui.confirmModal();
  await settle();
  assert.equal(ui.unsavedSettings, 0);
});

test('settings typed while a refresh runs are kept', async () => {
  const p = await index('settings');
  const { ui } = p;
  const slow = deferred();
  p.http['GET /indexes/movies/settings'] = () => slow.promise;
  await ui.refreshAll();
  ui.sets.drafts.stopWords.text = 'typed';
  slow.resolve({ ...SETTINGS, rankingRules: ['sort'] });
  await settle();
  assert.deepEqual([ui.sets.drafts.stopWords.text, ui.sets.drafts.rankingRules.text], ['typed', 'sort']);
});

test('index statistics', async () => {
  const p = await index('stats');
  const { ui } = p;
  assert.deepEqual(plain(ui.fieldRows), [{ k: 'id', n: 4, pct: 100 }, { k: 'title', n: 3, pct: 75 }]);
  for (const end of ['resolve', 'reject']) {
    ui.istats = null; ui.istatsError = '';
    const slow = deferred();
    p.http['GET /indexes/movies/stats'] = () => slow.promise;
    ui.loadIndexStats();
    ui.index = 'songs';
    slow[end](end === 'resolve' ? { numberOfDocuments: 9 } : 'late');
    await settle();
    assert.deepEqual([ui.istats, ui.istatsError, ui.fieldRows.length], [null, '', 0]);
    ui.index = 'movies';
  }
  p.http['GET /indexes/movies/stats'] = () => Promise.reject('denied');
  await ui.loadIndexStats();
  assert.equal(ui.istatsError, 'denied');
});

// ---------- Server pages ----------

test('overview; an answer for a connection that was left is ignored', async () => {
  const p = await open();
  const { ui } = p;
  assert.deepEqual([ui.recentTasks.length, ui.runningTasks], [1, 1]);
  for (const end of ['resolve', 'reject']) {
    await ui.selectConn('a');
    const slow = deferred();
    p.http['GET /tasks'] = (q, b, conn) => (conn === 'a' ? slow.promise : { results: [], total: 0 });
    ui.loadOverview();
    await ui.selectConn('b');
    await settle();
    slow[end](end === 'resolve' ? { results: [{ uid: 1 }], total: 9 } : 'late');
    await settle();
    assert.deepEqual([ui.recentTasks.length, ui.runningTasks, ui.overviewError], [0, 0, '']);
  }
  p.http['GET /tasks'] = () => Promise.reject('denied');
  await ui.loadOverview();
  assert.equal(ui.overviewError, 'denied');
});

test('task summaries', async () => {
  const { ui } = await open();
  const s = (details, type = 'x') => ui.taskSummary({ type, details });
  assert.equal(s(null), '');
  assert.equal(s({ receivedDocuments: 1200, indexedDocuments: 3, primaryKey: 'id' }), [ui.t('task.received', { n: '1,200' }), ui.t('task.indexed', { n: '3' }), 'primaryKey: id'].join(' · '));
  assert.equal(s({ deletedDocuments: 1, editedDocuments: 2, originalFilter: 'a = 1', matchedTasks: 4, dumpUid: 'd1' }),
    [ui.t('task.deleted', { n: '1' }), ui.t('task.edited', { n: '2' }), 'a = 1', ui.t('task.matched', { n: '4' }), 'd1'].join(' · '));
  assert.equal(s({ stopWords: [], synonyms: {} }, 'settingsUpdate'), 'stopWords, synonyms');
  assert.deepEqual([ui.taskIndex({ indexUid: 'm' }), ui.taskIndex({ details: { swaps: [{ indexes: ['a', 'b'] }] } }), ui.taskIndex({})], ['m', 'a↔b', '']);
  assert.equal(ui.statusCls('failed'), 'ts-failed');
});

test('task list: filters, pages, batches', async () => {
  const p = await open({ 'GET /tasks': (q) => ({ results: [{ uid: q.get('from') ? 1 : 2, status: 'enqueued' }], total: 2, next: q.get('from') ? null : 1 }), 'GET /batches': () => ({ results: [{ uid: 3 }], next: null }) });
  const { ui } = p;
  ui.go('tasks');
  await settle();
  await ui.loadTasks(true);
  assert.deepEqual([plain(ui.tasks.items.map((t) => t.uid)), ui.tasks.next], [[2, 1], null]);
  Object.assign(ui.tasks, { type: 'export', indexUid: ' m ', uids: '1, 2' });
  ui.toggleStatus('failed');
  ui.toggleStatus('enqueued');
  ui.toggleStatus('failed');
  await settle();
  assert.equal(decodeURIComponent(p.requests('GET /tasks').at(-1)[0]), '?limit=50&statuses=enqueued&types=export&indexUids=m&uids=1,2');
  ui.setTaskMode('batches');
  ui.setTaskMode('batches');
  await settle();
  assert.ok(p.requests('GET /batches')[0][0].includes('batchUids='));
  assert.equal(p.requests('GET /batches').length, 1);
  ui.showTask(ui.tasks.items[0]);
  assert.equal(ui.detail.kind, 'batch');
  for (const end of ['resolve', 'reject']) {
    const slow = deferred();
    p.http['GET /batches'] = () => slow.promise;
    ui.loadTasks();
    p.http['GET /batches'] = () => ({ results: [{ uid: 4 }], next: null });
    await ui.loadTasks();
    slow[end](end === 'resolve' ? { results: [], next: null } : 'late');
    await settle();
    assert.deepEqual([ui.tasks.items.length, ui.tasks.error, ui.tasks.loading], [1, '', false]);
  }
  p.http['GET /batches'] = () => Promise.reject('too old');
  await ui.loadTasks();
  assert.deepEqual([ui.tasks.error, ui.tasks.items.length], ['too old', 0]);
});

test('cancelling and deleting tasks', async () => {
  const p = await open({ 'GET /tasks': () => ({ results: [{ uid: 1, status: 'enqueued' }, { uid: 2, status: 'failed' }], total: 2, next: null }) });
  const { ui } = p;
  ui.go('tasks');
  await settle();
  ui.toggleTask(ui.tasks.items[0]);
  ui.toggleTask(ui.tasks.items[1]);
  ui.toggleTask(ui.tasks.items[1]);
  assert.deepEqual(plain(ui.selectedTasks.map((t) => t.uid)), [1]);
  ui.cancelTasks([1]);
  assert.deepEqual(plain(ui.modal.items), ['#1']);
  await finish(p);
  ui.deleteTasks([2, 3]);
  await finish(p);
  ui.tasks.type = 'export';
  ui.tasks.statuses = ['failed', 'enqueued'];
  ui.cancelMatching();
  await finish(p);
  ui.deleteMatching();
  await finish(p);
  ui.tasks.statuses = [];
  Object.assign(ui.tasks, { indexUid: 'm', uids: '4 5' });
  ui.deleteMatching();
  await finish(p);
  assert.deepEqual(p.requests('POST /tasks/cancel').map((r) => decodeURIComponent(r[0])), ['?uids=1', '?statuses=enqueued,processing&types=export']);
  assert.deepEqual(p.requests('DELETE /tasks').map((r) => decodeURIComponent(r[0])), ['?uids=2,3', '?statuses=failed&types=export', '?statuses=succeeded,failed,canceled&types=export&indexUids=m&uids=45']);
});

test('task panel: opening, documents, answers that come late', async () => {
  const p = await open({ 'GET /tasks/5': () => ({ uid: 5 }), 'GET /batches/6': () => ({ uid: 6 }), 'GET /tasks/5/documents': () => '{"id":1}' });
  const { ui } = p;
  await ui.openBatch(6);
  assert.equal(ui.detail.kind, 'batch');
  await ui.openTask(5);
  await ui.taskDocuments(5);
  assert.deepEqual([ui.detail.raw, ui.detail.title], ['{"id":1}', ui.t('tasks.payload', { uid: 5 })]);
  const slow = deferred();
  p.http['GET /tasks/5/documents'] = () => slow.promise;
  ui.taskDocuments(5);
  ui.showTask({ uid: 9 });
  slow.resolve('{"late":1}');
  await settle();
  assert.ok(!ui.detail.raw.includes('late'));
  for (const [open_, route] of [['openTask', 'GET /tasks/5'], ['openBatch', 'GET /batches/6']]) {
    const late = deferred();
    p.http[route] = () => late.promise;
    ui.closeDetail();
    ui[open_](+route.slice(-1));
    await ui.selectConn(ui.conn === 'a' ? 'b' : 'a');
    late.resolve({ uid: 1 });
    await settle();
    assert.equal(ui.detail.kind, '');
    p.http[route] = () => Promise.reject('not found');
    await ui[open_](+route.slice(-1));
    assert.equal(p.toasts().at(-1), 'err: not found');
  }
  p.backend.ConsoleSend = () => ({ status: 404, body: '{"message":"gone","code":"task_not_found"}' });
  await ui.taskDocuments(5);
  assert.equal(p.toasts().at(-1), 'err: gone (task_not_found)');
  p.backend.ConsoleSend = () => Promise.reject('lost');
  await ui.taskDocuments(5);
  assert.equal(p.toasts().at(-1), 'err: lost');
  assert.equal(ui.consoleError({ status: 502, body: '<html>' }), 'HTTP 502: <html>');
});

test('API keys', async () => {
  const p = await open({ 'PATCH /keys/k1': () => ({}), 'POST /keys': () => ({ uid: 'k2', name: '' }), 'DELETE /keys/k1': () => '' });
  const { ui } = p;
  ui.go('keys');
  await settle();
  const k = ui.keys.items[0];
  assert.deepEqual([ui.maskKey(k.key), ui.maskKey(''), ui.searchKeys.length], ['abcdef…ijkl', '', 1]);
  ui.openKeyEditor(k);
  ui.modal.form.name = '';
  ui.modal.form.description = ' d ';
  await ui.confirmModal();
  assert.deepEqual([last(p, 'PATCH /keys/k1')[1], ui.modal.type], [{ name: null, description: 'd' }, '']);
  ui.openKeyEditor();
  ui.toggleAction('search');
  await ui.confirmModal();
  assert.equal(ui.modal.error, ui.t('keys.noActions'));
  ui.toggleAction('tasks.get');
  Object.assign(ui.modal.form, { name: 'N', indexes: ' ', expiresAt: '2030-01-01T00:00:00Z', uid: ' u ' });
  await ui.confirmModal();
  assert.deepEqual(last(p, 'POST /keys')[1], { name: 'N', description: null, actions: ['tasks.get'], indexes: ['*'], expiresAt: '2030-01-01T00:00:00.000Z', uid: 'u' });
  assert.equal(p.toasts().at(-1), 'ok: ' + ui.t('keys.created', { name: 'k2' }));
  ui.askDeleteKey(k);
  await ui.confirmModal();
  assert.equal(p.requests('DELETE /keys/k1').length, 1);

  p.backend.TenantToken = () => 'jwt';
  ui.openToken(k);
  ui.modal.form.expires = '2030-01-01T00:00:00Z';
  await ui.confirmModal();
  assert.deepEqual([ui.modal.form.token, p.called('TenantToken')[0]], ['jwt', ['abcdefghijkl', 'k1', '{\n  "*": {}\n}', 1893456000]]);
  p.backend.TenantToken = () => Promise.reject('bad rules');
  ui.openToken();
  await ui.confirmModal();
  assert.equal(ui.modal.error, 'bad rules');
  p.http['GET /keys'] = () => Promise.reject('master key needed');
  await ui.loadKeys();
  assert.equal(ui.keys.error, 'master key needed');
  let n = 0;
  p.http['GET /keys'] = () => ({ results: n++ < 2 ? Array(200).fill({ uid: 'x', actions: [] }) : [], total: 999 });
  await ui.loadKeys();
  assert.equal(ui.keys.items.length, 400, 'stops when a page is empty');
});

test('operations: features, dumps, webhooks, network, metrics, logs, export', async () => {
  const p = await open({ 'PATCH /experimental-features': () => ({ metrics: true }), 'POST /webhooks': () => ({}), 'PATCH /webhooks/w1': () => ({}), 'DELETE /webhooks/w1': () => '', 'POST /logs/stderr': () => '', 'GET /metrics': () => '# m', 'POST /tasks/compact': () => '' });
  const { ui } = p;
  ui.go('ops');
  await settle();
  assert.deepEqual([ui.ops.webhooks.length, ui.ops.network], [1, '{\n  "self": null\n}']);
  await ui.loadMetrics();
  assert.equal(ui.ops.metrics, '# m');
  await ui.toggleFeature('metrics');
  assert.deepEqual([last(p, 'PATCH /experimental-features')[1], ui.features.metrics], [{ metrics: true }, true]);
  ui.askDump();
  await finish(p);
  ui.askSnapshot();
  await finish(p);
  assert.deepEqual([p.requests('POST /dumps').length, p.requests('POST /snapshots').length], [1, 1]);
  ui.askCompactTasks();
  ui.modal.confirmText = 'a';
  await ui.confirmModal();
  assert.equal(p.requests('POST /tasks/compact').length, 1);

  ui.openWebhook();
  ui.modal.form.headers = '{';
  await ui.confirmModal();
  assert.ok(ui.modal.error);
  Object.assign(ui.modal.form, { url: ' http://y ', headers: '' });
  await ui.confirmModal();
  assert.deepEqual(last(p, 'POST /webhooks')[1], { url: 'http://y', headers: {} });
  ui.openWebhook(ui.ops.webhooks[0]);
  await ui.confirmModal();
  assert.deepEqual(last(p, 'PATCH /webhooks/w1')[1], { url: 'http://x', headers: { a: '1' } });
  ui.askDeleteWebhook(ui.ops.webhooks[0]);
  await ui.confirmModal();
  assert.equal(p.requests('DELETE /webhooks/w1').length, 1);

  ui.ops.network = '{';
  await ui.saveNetwork();
  assert.equal(ui.modal.type, '');
  ui.ops.network = '{"self":"x"}';
  await ui.saveNetwork();
  await finish(p);
  assert.deepEqual([last(p, 'PATCH /network')[1], ui.ops.network], [{ self: 'x' }, '{\n  "self": null\n}']);
  p.http['PATCH /network'] = () => ({ self: 'x' }); // older versions answer at once
  await ui.saveNetwork();
  await finish(p);

  ui.openExportRemote();
  Object.assign(ui.modal.form, { url: ' http://r ', apiKey: 'K', indexes: 'a*, b', filter: 'x = 1', payloadSize: ' 5 MiB ' });
  await finish(p);
  assert.deepEqual(last(p, 'POST /export')[1], { url: 'http://r', indexes: { 'a*': { filter: 'x = 1' }, b: { filter: 'x = 1' } }, apiKey: 'K', payloadSize: '5 MiB' });
  await ui.setLogLevel('debug');
  assert.deepEqual(last(p, 'POST /logs/stderr')[1], { target: 'debug' });

  for (const r of ['PATCH /experimental-features', 'POST /logs/stderr', 'GET /webhooks', 'GET /network', 'GET /metrics']) p.http[r] = () => Promise.reject('denied');
  await ui.toggleFeature('metrics');
  await ui.setLogLevel('debug');
  assert.deepEqual(p.toasts().slice(-2), ['err: denied', 'err: denied']);
  ui.loadOps();
  await ui.loadMetrics();
  await settle();
  assert.deepEqual([ui.ops.webhooksError, ui.ops.networkError, ui.ops.metricsError], ['denied', 'denied', 'denied']);
  p.backend.ConsoleSend = () => ({ status: 400, body: 'off' });
  await ui.loadMetrics();
  assert.equal(ui.ops.metricsError, 'HTTP 400: off');
});

test('operations: answers for a connection that was left are ignored', async () => {
  const p = await open();
  const { ui } = p;
  ui.go('ops');
  await settle();
  const slow = deferred();
  for (const r of ['GET /webhooks', 'GET /network', 'GET /metrics', 'PATCH /experimental-features']) p.http[r] = () => slow.promise;
  ui.loadOps();
  ui.loadMetrics();
  ui.toggleFeature('metrics');
  await ui.selectConn('b');
  slow.resolve({ results: [1], late: true });
  await settle();
  assert.deepEqual([ui.ops.webhooks, ui.ops.network, ui.ops.metrics, 'late' in ui.features], [null, '', '', false]);
});

// ---------- Request console ----------

test('request console: routes, templates, read-only', async () => {
  const p = await open();
  const { ui } = p;
  p.refs.conPath = element();
  ui.pickRoute({ target: { value: '' } });
  assert.equal(ui.con.path, '/version');
  const ev = { target: { value: 'POST /indexes/{index}/search' } };
  ui.pickRoute(ev);
  await settle();
  assert.deepEqual([ui.con.method, ui.con.path, JSON.parse(ui.con.body), ev.target.value, p.refs.conPath.focused], ['POST', '/indexes/{index}/search', { q: '', limit: 20 }, '', 1]);
  ui.index = 'movies';
  ui.pickRoute({ target: { value: 'GET /indexes/{index}/stats' } });
  assert.deepEqual([ui.con.path, ui.con.body, ui.conHasBody, ui.routeMatches.length], ['/indexes/movies/stats', '', false, 1]);
  await ui.selectConn('b'); // read-only
  for (const [m, path, blocked] of [['GET', '/x', false], ['POST', '/indexes/a/search?x=1', false], ['POST', '/multi-search/', false], ['POST', '/indexes', true], ['POST', '/indexes/a/documents/delete', true], ['PUT', '/indexes/a/search', true], ['DELETE', '/tasks', true]]) {
    Object.assign(ui.con, { method: m, path });
    assert.equal(ui.conBlocked, blocked, m + path);
  }
  await ui.consoleSend();
  assert.equal(p.called('ConsoleSend').length, 0);
});

test('request console: answers, tasks, history, curl', async () => {
  const p = await open();
  const { ui } = p;
  const answer = (status, body, type = 'application/json') => () => ({ status, body, headers: [['Content-Type', type]] });
  p.backend.ConsoleSend = answer(200, `{"v":${BIG}}`);
  await ui.consoleSend();
  assert.deepEqual([ui.con.resp.pretty, ui.statusClass, ui.con.busy], [`{\n  "v": ${BIG}\n}`, 'ok', false]);
  p.backend.ConsoleSend = answer(202, '{"taskUid":7}');
  Object.assign(ui.con, { method: 'POST', path: ' /dumps ', body: '' });
  await ui.consoleSend();
  assert.equal(ui.tracked[0].uid, 7);
  const n = p.requests('GET /stats').length;
  p.backend.ConsoleSend = answer(204, 'plain', 'text/plain');
  Object.assign(ui.con, { method: 'DELETE', path: '/webhooks/w', body: '{"a":1.0}' });
  await ui.consoleSend();
  assert.deepEqual([ui.con.resp.pretty, p.requests('GET /stats').length], ['plain', n + 1]);
  for (const [status, cls] of [[404, 'warn'], [500, 'err']]) { ui.con.resp.status = status; assert.equal(ui.statusClass, cls); }
  await ui.consoleSend();
  assert.deepEqual(plain(ui.con.history.map((h) => h.label)), ['DELETE /webhooks/w', 'POST /dumps', 'GET /version']);
  ui.formatConsoleBody();
  assert.equal(ui.con.body, '{\n  "a": 1.0\n}');
  ui.con.body = '{';
  ui.formatConsoleBody();
  assert.ok(p.toasts().at(-1).startsWith('err: '));
  p.backend.CopyText = () => null;
  ui.copyConsoleCurl();
  ui.useHistory(ui.con.history[2]);
  ui.copyConsoleCurl();
  const [first, second] = p.called('CopyText').map((c) => c[0]);
  assert.ok(first.includes('--data-binary') && !second.includes('--data-binary') && second.includes('http://h1/version'));
  p.backend.ConsoleSend = () => Promise.reject('refused');
  await ui.consoleSend();
  assert.deepEqual([ui.con.error, ui.con.resp], ['refused', null]);
  p.backend.ConsoleCancel = () => null;
  ui.consoleCancel();
  assert.deepEqual(p.called('ConsoleCancel'), [['a']]);
  for (const end of ['resolve', 'reject']) {
    const slow = deferred();
    p.backend.ConsoleSend = () => slow.promise;
    ui.consoleSend();
    ui.consoleSend(); // still busy
    await ui.selectConn(ui.conn === 'a' ? 'b' : 'a');
    slow[end](end === 'resolve' ? { status: 200, body: 'late' } : 'late');
    await settle();
    assert.deepEqual([ui.con.resp, ui.con.error, ui.con.busy, ui.con.history.length], [null, '', false, 3], 'the history is kept');
  }
});

test('refreshing by itself, per page', async () => {
  const p = await open();
  const { ui } = p;
  const n = (r) => p.requests(r).length;
  for (const [view, tab, route] of [['overview', '', 'GET /tasks'], ['tasks', '', 'GET /tasks'], ['index', 'stats', 'GET /indexes/movies/stats']]) {
    ui.tab = tab;
    ui.go(view, view === 'index' ? 'movies' : '');
    await settle();
    const before = n(route);
    ui.tick();
    await settle();
    assert.ok(n(route) > before, view);
  }
  ui.go('tasks');
  await settle();
  ui.tasks.selected = [1];
  const before = n('GET /tasks');
  ui.tick();
  await settle();
  assert.equal(n('GET /tasks'), before, 'the selection is not disturbed');
  for (const view of ['tasks', 'overview']) {
    ui.go(view);
    await settle();
    const b = n('GET /tasks');
    ui.trackTask(7, 'x', null, true);
    await p.advance(400);
    assert.ok(n('GET /tasks') > b, 'a finished task is shown on ' + view);
  }
  ui.setTab('documents');
  ui.server = null;
  ui.go('keys');
  assert.equal(n('GET /keys'), 0, 'nothing is asked without a server');
  ui.server = { version: '1.57.0' };
  ui.go('index', '');
  ui.afterDocsChange();
});
