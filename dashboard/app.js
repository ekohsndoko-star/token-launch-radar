// Token Launch Radar — the board page. Reads window.RADAR_DATA (written by main.ts),
// filters, sorts and pages it, and opens a detail view for any protocol.
(function () {
  var DATA = window.RADAR_DATA || { rows: [], watchlist: [], as_of: '', floor_usd: 0 };
  var ROWS = DATA.rows || [];
  var PAGE_SIZE = 50;

  var params = new URLSearchParams(window.location.search);
  var state = {
    q: params.get('q') || '',
    category: params.get('category') || '',
    chain: params.get('chain') || '',
    status: params.get('status') || '',
    sort: params.get('sort') || 'value',
    page: Math.max(1, parseInt(params.get('page') || '1', 10) || 1),
    slug: params.get('slug') || '',
  };

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function fmtUsd(v) {
    if (v >= 1e12) return '$' + (v / 1e12).toFixed(2) + 'T';
    if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
    if (v >= 1e3) return '$' + (v / 1e3).toFixed(0) + 'K';
    return '$' + v;
  }
  function fmtPct(v) {
    // change_7d arrives in per cent already (median -8.22 in the snapshot).
    if (v === null || v === undefined) return '—';
    var p = v.toFixed(1) + '%';
    return (v > 0 ? '+' : '') + p;
  }
  function pctClass(v) {
    if (v === null || v === undefined) return '';
    return v > 0 ? 'up' : v < 0 ? 'down' : '';
  }

  // ---- stats header -------------------------------------------------------
  var preToken = ROWS.filter(function (r) { return !r.has_token; }).length;
  var watch = DATA.watchlist ? DATA.watchlist.length : 0;
  document.getElementById('stats').innerHTML =
    '<div class="stat"><b>' + ROWS.length + '</b><span>protocols ranked</span></div>' +
    '<div class="stat"><b>' + watch + '</b><span>on the watchlist</span></div>' +
    '<div class="stat"><b>' + preToken + '</b><span>with no token recorded</span></div>' +
    '<div class="stat"><b>' + fmtUsd(DATA.floor_usd || 50000000) + '</b><span>watchlist floor</span></div>';
  document.getElementById('fine').textContent =
    'Snapshot as of ' + (DATA.as_of || '—') + ' · ' + ROWS.length + ' protocols · values are the radar’s own claim, not a prediction of a launch.';

  // ---- filter controls ----------------------------------------------------
  var catSel = document.getElementById('category');
  var chainSel = document.getElementById('chain');
  var cats = {};
  var chains = {};
  ROWS.forEach(function (r) {
    cats[r.category] = true;
    (r.chains || []).forEach(function (c) { chains[c] = true; });
  });
  Object.keys(cats).sort().forEach(function (c) {
    var o = document.createElement('option');
    o.value = c; o.textContent = c;
    catSel.appendChild(o);
  });
  Object.keys(chains).sort().forEach(function (c) {
    var o = document.createElement('option');
    o.value = c; o.textContent = c;
    chainSel.appendChild(o);
  });
  document.getElementById('q').value = state.q;
  catSel.value = state.category;
  chainSel.value = state.chain;
  document.getElementById('status').value = state.status;
  document.getElementById('sort').value = state.sort;

  function filtered() {
    var q = state.q.trim().toLowerCase();
    var list = ROWS.filter(function (r) {
      if (state.category && r.category !== state.category) return false;
      if (state.chain && (r.chains || []).indexOf(state.chain) === -1) return false;
      if (state.status === 'pre' && r.has_token) return false;
      if (state.status === 'live' && !r.has_token) return false;
      if (q && (r.name + ' ' + r.slug).toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
    var s = state.sort;
    list.sort(function (a, b) {
      if (s === 'tvl') return b.tvl_usd - a.tvl_usd;
      if (s === 'change') return (b.change_7d || 0) - (a.change_7d || 0);
      if (s === 'name') return a.name.localeCompare(b.name);
      return a.rank - b.rank;
    });
    return list;
  }

  function rowHtml(r) {
    var status = r.has_token
      ? '<span class="badge live">TOKEN RECORDED</span>'
      : '<span class="badge pre">NO TOKEN RECORDED</span>';
    return '<tr data-slug="' + esc(r.slug) + '"' + (state.slug === r.slug ? ' class="selected"' : '') + '>' +
      '<td class="rank">' + r.rank + '</td>' +
      '<td><span class="name">' + esc(r.name) + '</span>' + (r.on_watchlist ? ' <span class="tag watch">WATCHLIST</span>' : '') + '<br><span class="slug">' + esc(r.slug) + '</span></td>' +
      '<td><span class="tag">' + esc(r.category) + '</span></td>' +
      '<td>' + esc((r.chains || []).slice(0, 3).join(', ')) + ((r.chains || []).length > 3 ? ' +' + ((r.chains || []).length - 3) : '') + '</td>' +
      '<td class="num">' + fmtUsd(r.tvl_usd) + '</td>' +
      '<td class="num ' + pctClass(r.change_7d) + '">' + fmtPct(r.change_7d) + '</td>' +
      '<td>' + status + '</td>' +
      '<td class="num value">' + fmtUsd(r.implied_value_usd) + '</td></tr>';
  }

  function render() {
    var list = filtered();
    var pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    if (state.page > pages) state.page = pages;
    var start = (state.page - 1) * PAGE_SIZE;
    var slice = list.slice(start, start + PAGE_SIZE);
    var tbody = document.getElementById('rows');
    tbody.innerHTML = slice.length
      ? slice.map(rowHtml).join('')
      : '<tr><td colspan="8" class="empty">No protocols match these filters.</td></tr>';
    document.getElementById('pageinfo').textContent =
      list.length === 0 ? '0 protocols' : 'Page ' + state.page + ' of ' + pages + ' · ' + list.length + ' protocols';
    document.getElementById('prev').disabled = state.page <= 1;
    document.getElementById('next').disabled = state.page >= pages;
  }

  function factorRow(label, v) {
    return '<tr><td>' + label + '</td><td>× ' + v.toFixed(2) + '</td></tr>';
  }

  function openDetail(slug) {
    var r = null;
    for (var i = 0; i < ROWS.length; i++) if (ROWS[i].slug === slug) { r = ROWS[i]; break; }
    var box = document.getElementById('detail');
    if (!r) { box.hidden = true; box.innerHTML = ''; state.slug = ''; return; }
    state.slug = slug;
    var f = r.factors || {};
    box.innerHTML =
      '<button class="close" type="button" id="closedetail">Close ×</button>' +
      '<h2>#' + r.rank + ' · ' + esc(r.name) + '</h2>' +
      '<p class="meta">' + esc(r.slug) + ' · ' + esc(r.category) + ' · ' + esc((r.chains || []).join(', ')) +
      ' · listed ' + (r.listed_at || 'unknown') + ' · ' + (r.has_token ? 'token already trades — launch value already priced' : 'no token recorded') + '</p>' +
      '<div class="facts">' +
      '<div class="fact"><b>' + fmtUsd(r.implied_value_usd) + '</b><span>implied value</span></div>' +
      '<div class="fact"><b>' + fmtUsd(r.tvl_usd) + '</b><span>TVL</span></div>' +
      '<div class="fact"><b class="' + pctClass(r.change_7d) + '">' + fmtPct(r.change_7d) + '</b><span>TVL, 7 days</span></div>' +
      '<div class="fact"><b>' + (r.chains || []).length + '</b><span>chains</span></div>' +
      '</div>' +
      '<h3>How to farm it</h3><ol>' +
      r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') +
      '</ol>' +
      '<h3>How the value is built</h3>' +
      '<table class="model"><tbody>' +
      '<tr><td>Base — TVL<sup>0.55</sup> × 20,000</td><td>' + fmtUsd(Math.round(20000 * Math.pow(r.tvl_usd, 0.55))) + '</td></tr>' +
      factorRow('Growth — 7d TVL change', f.growth || 1) +
      factorRow('Age — years listed (max 4)', f.age || 1) +
      factorRow('Chains — multi-chain reach', f.chains || 1) +
      factorRow('Category — value capture', f.category || 1) +
      factorRow('Token — recorded token cut', f.token || 1) +
      factorRow('Watchlist rule — excluded product cut', f.excluded || 1) +
      (f.exclusion ? '<tr><td colspan="2">Watchlist rule: ' + esc(f.exclusion) + '.</td></tr>' : '') +
      '</tbody></table>';
    box.hidden = false;
    document.getElementById('closedetail').addEventListener('click', function () { openDetail(''); render(); });
  }

  // ---- events -------------------------------------------------------------
  document.getElementById('q').addEventListener('input', function (e) { state.q = e.target.value; state.page = 1; render(); });
  catSel.addEventListener('change', function (e) { state.category = e.target.value; state.page = 1; render(); });
  chainSel.addEventListener('change', function (e) { state.chain = e.target.value; state.page = 1; render(); });
  document.getElementById('status').addEventListener('change', function (e) { state.status = e.target.value; state.page = 1; render(); });
  document.getElementById('sort').addEventListener('change', function (e) { state.sort = e.target.value; state.page = 1; render(); });
  document.getElementById('prev').addEventListener('click', function () { if (state.page > 1) { state.page--; render(); } });
  document.getElementById('next').addEventListener('click', function () { state.page++; render(); });
  document.getElementById('rows').addEventListener('click', function (e) {
    var tr = e.target.closest ? e.target.closest('tr[data-slug]') : null;
    if (tr) { openDetail(tr.getAttribute('data-slug')); render(); }
  });

  render();
  if (state.slug) openDetail(state.slug);
})();
