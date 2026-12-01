const PAGE = 40;
const $ = id => document.getElementById(id);
let seed = Math.random().toString(36).slice(2), ver = 0;
// This tab's folder, relative to the top-level one ('' = top level, null = none open). Every request names it: the
// server has no "current folder", so tabs on different folders never affect each other.
let folder = null;
// Keyed URL: it.k comes from the server (file mtime+size), so a URL only changes when the file does
const url = (kind, it) => `/${kind}/${it.id}?k=${it.k}&folder=${encodeURIComponent(folder)}`;
let offset = 0, total = 0, loading = false, done = false, gen = 0, listed = [];

async function loadMore() {
  if (loading || done || folder === null) return;
  loading = true;
  const g = gen;
  const p = new URLSearchParams({ folder, offset, limit: PAGE, sort: $('rand').checked ? 'random' : $('sort').value, seed, kind: $('kind').value, q: $('q').value });
  let res, r;
  try {
    res = await fetch('/api/items?' + p);
    r = await res.json();
  } catch (e) {
    if (g !== gen) return;  // a newer listing owns `loading` now
    loading = false;
    setTimeout(loadMore, 1000);
    return;
  }
  if (g !== gen) return;
  if (!res.ok) {
    done = true;
    loading = false;
    $('status').textContent = r.error === 'Invalid folder' ? 'Folder not found' : r.error || 'Request failed';
    return;
  }
  if (listed.length > 0 && r.ver !== ver) {
    // The folder changed under us: adopting the new ver would let the old, still-selected tiles act on
    // whatever the new list holds at their ids. Keep the old ver (so actions get the server's 409) and stop.
    done = true;
    loading = false;
    toast('Folder changed — reload to continue');
    return;
  }
  total = r.total;
  ver = r.ver;
  for (const it of r.items) { listed.push(it); $('grid').appendChild(tile(it, listed.length - 1)); }
  offset += r.items.length;
  done = offset >= total;
  $('count').textContent = `${offset} / ${total}`;
  $('status').textContent = total === 0 ? 'No files found.' : done ? 'End.' : '';
  loading = false;
  if (!done && $('sentinel').getBoundingClientRect().top < innerHeight + 600) loadMore();
}

// Only videos near the viewport hold a source, so they don't exhaust the browser's connection limit
const playObs = new IntersectionObserver(es => {
  for (const e of es) {
    const v = e.target;
    if (e.isIntersecting) {
      if (!v.getAttribute('src')) v.src = v.dataset.src;
      v.play().catch(() => {});
    } else {
      v.pause();
      if (v.getAttribute('src')) { v.removeAttribute('src'); v.load(); }
    }
  }
}, { rootMargin: '300px' });

function markWide(d, w, h) {
  if (w && h && w / h > 1.15) d.classList.add('wide');
}

function tile(it, index) {
  const d = document.createElement('div');
  d.className = 'tile';
  const thumb = url('thumb', it);
  if (it.kind === 'image') {
    d.innerHTML = `<img loading="lazy" decoding="async" src="${thumb}" width="${it.width || '600'}" height="${it.height || '450'}">`;
    const im = d.firstChild;
    im.onload = () => markWide(d, im.naturalWidth, im.naturalHeight);
    im.onerror = () => { im.style.visibility = 'hidden'; };  // e.g. 503 while iCloud downloads: empty tile, no broken icon
  } else {
    d.innerHTML = `<video muted loop playsinline preload="metadata" poster="${thumb}" data-src="${url('preview', it)}"></video>`;
    const v = d.firstChild;
    v.autoplay = true;
    v.onloadedmetadata = () => markWide(d, v.videoWidth, v.videoHeight);
    playObs.observe(v);
  }
  const l = document.createElement('div');
  l.className = 'label';
  l.textContent = it.path;
  d.appendChild(l);
  d.dataset.index = index;
  it.el = d;
  return d;
}

function reset() {
  gen++;
  seed = Math.random().toString(36).slice(2);
  closeLb();
  for (const v of $('grid').querySelectorAll('video')) { v.removeAttribute('src'); v.load(); }
  playObs.disconnect(); offset = 0; done = false; loading = false; listed = [];
  $('grid').innerHTML = '';
  scrollTo(0, 0);
  loadMore();
}

new IntersectionObserver(es => { if (es[0].isIntersecting) loadMore(); }, { rootMargin: '800px' }).observe($('sentinel'));

let t;
$('q').oninput = () => { clearTimeout(t); t = setTimeout(reset, 250); };
$('kind').onchange = $('sort').onchange = $('rand').onchange = reset;
// Shows the current location in the title and on the folder button
function setLocation(path, base) {
  const name = path || base;
  document.title = 'Civit-RV - ' + name;
  $('folder').textContent = '📁 ' + name;
  $('folder').title = 'Change folder (' + name + ')';
}
let baseName = '';
let nav = 0;
// Shows a folder in this tab. `scan` re-reads it from disk and makes it the default for tabs opened without a folder;
// history is 'push', 'replace' or 'none' (Back/Forward). The latest call wins; nothing changes until the server answers.
async function openFolder(path, { history: how, scan }) {
  const n = ++nav;
  let res, r;
  try {
    const arg = path === null ? '' : `?${scan ? 'path' : 'folder'}=${encodeURIComponent(path)}`;
    res = await fetch((scan ? '/api/folder' : '/api/info') + arg, { cache: 'no-store' });
    r = await res.json();
  } catch (e) {
    if (n !== nav) return;
    if (scan) return toast('Network error');
    setTimeout(() => { if (n === nav) openFolder(path, { history: how, scan }); }, 1000);  // page load or Back: keep trying
    return;
  }
  if (n !== nav) return;
  if (!res.ok) {
    if (scan) return toast(r.error || 'Request failed');  // the tab stays where it was
    folder = null;
    setLocation(path, baseName);
    closeOverlays();
    reset();
    total = 0;
    $('count').textContent = '';
    $('status').textContent = r.error === 'Invalid folder' ? 'Folder not found' : r.error || 'Request failed';
    return;
  }
  folder = r.path;
  if (r.base) baseName = r.base;
  setLocation(folder, baseName);
  const to = '/?folder=' + encodeURIComponent(folder);
  if (how === 'push' && location.pathname + location.search !== to) history.pushState(null, '', to);
  else if (how !== 'none') history.replaceState(null, '', to);
  closeOverlays();
  reset();
}
// Everything that belongs to the folder being left (reset() itself closes the lightbox and the selection)
function closeOverlays() {
  closeMv();
  closeConfirm?.(false);
  closeRename?.();
  closeReport?.();
}
const urlFolder = () => new URLSearchParams(location.search).get('folder');
addEventListener('popstate', () => openFolder(urlFolder(), { history: 'none', scan: false }));
$('rescan').onclick = async () => {
  const f = folder;
  if (f === null) return;
  let error;
  try {
    const res = await fetch('/api/rescan?folder=' + encodeURIComponent(f));
    if (!res.ok) error = (await res.json()).error || 'Request failed';
  } catch (e) { error = 'Network error'; }
  if (folder !== f) return;
  if (error) toast(error === 'Invalid folder' ? 'Folder not found' : error);
  else reset();
};

let cur = -1;
// Points the lightbox element of item `it` (if still current) at src: the /media URL or a blob URL of the prefetched file
function showSrc(it, src) {
  const el = $('lbmedia').firstChild;
  if (listed[cur] !== it || !el) return;
  if (it.kind !== 'image') { el.src = src; return; }
  const full = new Image();
  full.onload = () => { if (listed[cur] === it && $('lbmedia').firstChild === el) el.src = src; };
  full.src = src;
}
function openLb(i, dir = 1) {
  const it = listed[i];
  if (!it) return;
  if (it.moved) {
    const n = i + dir;
    return n >= 0 && n < listed.length ? openLb(n, dir) : closeLb();
  }
  cur = i;
  const pre = prepareShare(it);  // true: the share prefetch supplies the file (blob URL), so /media is not requested here
  if (it.kind === 'image') {
    // Show the cached thumb at once, swap in the full image when it has loaded (if still on this item)
    $('lbmedia').innerHTML = `<img src="${url('thumb', it)}">`;
    if (!pre) showSrc(it, url('media', it));
  } else {
    $('lbmedia').innerHTML = `<video ${pre ? `poster="${url('thumb', it)}"` : `src="${url('media', it)}"`} controls autoplay loop muted playsinline></video>`;
    $('lbmedia').firstChild.muted = true;
  }
  $('lbinfo').textContent = `${it.path} · ${(it.size / 1048576).toFixed(2)} MB · ${new Date(it.mtime * 1000).toLocaleString()}`;
  $('lb').classList.add('open');
  for (const n of [listed[i - 1], listed[i + 1]]) {
    if (n && !n.moved) new Image().src = url(n.kind === 'image' ? 'media' : 'thumb', n);
  }
  if (i >= listed.length - 3) loadMore();
}
function closeLb() { cancelShare(); $('lb').classList.remove('open'); $('lbmedia').innerHTML = ''; cur = -1; }
$('backbtn').onclick = closeLb;
$('lb').onclick = e => { if (e.target === $('lb')) closeLb(); };
addEventListener('keydown', e => {
  if (cur < 0) return;
  if (e.target.closest?.('input, textarea') || $('rename').classList.contains('open') || $('reportsheet').classList.contains('open')) return;
  if ($('mv').classList.contains('open')) { if (e.key === 'Escape') closeMv(); return; }
  if (e.key === 'Escape') closeLb();
  if (e.key === 'ArrowRight') openLb(Math.min(cur + 1, listed.length - 1), 1);
  if (e.key === 'ArrowLeft') openLb(Math.max(cur - 1, 0), -1);
});

const RED = new Set(['hen', 'ai', 'big', 'nn', 'hot']);
function dropItem(it) {
  it.moved = true;
  it.el.remove();
  offset--; total--;
  $('count').textContent = `${offset} / ${total}`;
}

let toastTimer;
function toast(msg, kind = 'error') {
  const t = $('toast');
  t.textContent = msg;
  t.classList.toggle('ok', kind === 'ok');
  t.style.display = 'block';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.style.display = 'none', 3000);
}

// Folder navigator overlay shared by "open folder" and "move to folder".
// Tapping a folder that has subfolders goes into it; a folder without subfolders is chosen directly.
// The "here" button chooses the folder being shown (including the top-level folder).
let pick = 0;  // bumped when the navigator closes or moves on, so a late answer can't reopen it
async function pickFolder(title, hereLabel, startPath, onPick) {
  async function show(path) {
    const n = ++pick;
    let r;
    const p = new URLSearchParams({ folder: folder ?? '' });
    if (path !== null) p.set('path', path);
    try { r = await (await fetch('/api/folders?' + p)).json(); }
    catch (e) { if (n === pick) toast('Could not load folders'); return; }
    if (n !== pick) return;
    if (r.error) return toast(r.error);
    $('mvtitle').textContent = title;
    const crumbs = $('mvcrumbs');
    crumbs.innerHTML = '';
    r.crumbs.forEach((c, i) => {
      if (i) crumbs.append('›');
      const b = document.createElement('button');
      b.textContent = c.name;
      b.onclick = () => show(c.path);
      crumbs.append(b);
    });
    $('mvhere').textContent = `${hereLabel}: ${r.crumbs[r.crumbs.length - 1].name}`;
    $('mvhere').onclick = () => onPick(r.path);
    const grid = $('mvgrid');
    grid.innerHTML = '';
    for (const f of r.folders) {
      const b = document.createElement('button');
      b.className = 'fbtn' + (f.path === r.current ? ' cur' : '') + (RED.has(f.name.toLowerCase()) ? ' red' : '');
      b.append((f.subdirs ? '📂 ' : '') + f.name);
      const cnt = document.createElement('span');
      cnt.className = 'cnt';
      cnt.textContent = f.subdirs ? `${f.subdirs} folders · ${f.files} files` : `${f.files} files`;
      b.append(cnt);
      b.onclick = () => f.subdirs ? show(f.path) : onPick(f.path);
      grid.appendChild(b);
    }
    $('mv').scrollTo(0, 0);
    $('mv').classList.add('open');
  }
  show(startPath);
}

$('folder').onclick = () => pickFolder('Open folder', 'Open', null, path => openFolder(path, { history: 'push', scan: true }));

$('delbtn').onclick = async () => {
  const it = listed[cur];
  if (!it || !await confirmDelete([it])) return;
  const g = gen;
  const r = await batch('delete', [it]);
  if (r?.ok.length) { if (g === gen) closeLb(); toast('Deleted 1 file', 'ok'); }
  else if (r?.failed.length) toast(r.failed[0].error);
};

function closeMv() { pick++; $('mv').classList.remove('open'); }
$('mvclose').onclick = closeMv;
$('mvbtn').onclick = () => {
  const it = listed[cur];
  if (!it) return;
  pickFolder('Move to folder', 'Move here', '', async dest => {
    const g = gen;
    const r = await batch('move', [it], { dest });
    if (!r) return;
    if (r.ok.length) { if (g === gen) { closeMv(); closeLb(); } toast('Moved 1 file', 'ok'); }
    else if (r.failed.length) toast(r.failed[0].error);
  });
};

// Auto-scroll: seconds per grid row set by the speed slider (10s left, 4.5s middle, 1.5385s right; exponential)
function rowSeconds() {
  const v = +$('speed').value;
  return v <= 50 ? 10 * 0.45 ** (v / 50) : 4.5 * (1.5385 / 4.5) ** ((v - 50) / 50);
}
let autoPos = 0, autoLast = 0;
function autoStep(now) {
  if (!$('auto').checked) return;
  requestAnimationFrame(autoStep);
  const dt = Math.min(now - autoLast, 100) / 1000;
  autoLast = now;
  if (cur >= 0 || Sel.active || $('mv').classList.contains('open') || $('reportsheet').classList.contains('open')) { autoPos = scrollY; return; }
  // Re-sync when the user scrolled manually or the page was reset
  if (Math.abs(scrollY - autoPos) > 2) autoPos = scrollY;
  const tile = $('grid').firstElementChild;
  if (!tile) return;
  const row = tile.offsetHeight + parseFloat(getComputedStyle($('grid')).rowGap || 0);
  autoPos += row / rowSeconds() * dt;
  scrollTo(0, autoPos);
}
$('auto').onchange = () => {
  if ($('auto').checked) { autoPos = scrollY; autoLast = performance.now(); requestAnimationFrame(autoStep); }
};

// Grid columns: 4 -> 5 -> 6 -> 4. Only the CSS variable changes, so tiles (and any selection) stay as they are.
const COLS = [4, 5, 6];
let cols = 4;
function setCols(n) {
  cols = n;
  document.documentElement.style.setProperty('--cols', n);
  $('cols').textContent = '▦ ' + n;
}

// Remember sort/filter/random/speed/columns per device (localStorage can throw in private mode, so it is optional)
const PREFS = ['kind', 'sort', 'rand', 'speed'];
function prefValue(id) { return $(id).type === 'checkbox' ? $(id).checked : $(id).value; }
function savePrefs() {
  try { localStorage.setItem('prefs', JSON.stringify({ ...Object.fromEntries(PREFS.map(k => [k, prefValue(k)])), cols })); } catch (e) {}
}
try {
  const saved = JSON.parse(localStorage.getItem('prefs') || '{}');
  for (const id of PREFS) {
    if (!(id in saved)) continue;
    if ($(id).type === 'checkbox') $(id).checked = !!saved[id]; else $(id).value = saved[id];
  }
  if (COLS.includes(saved.cols)) setCols(saved.cols);
} catch (e) {}
for (const id of PREFS) $(id).addEventListener('change', savePrefs);

$('cols').onclick = () => {
  // Keep the tile at the top of the viewport at the top after the rows reflow
  const hh = document.querySelector('header').offsetHeight;
  const first = [...$('grid').children].find(t => t.getBoundingClientRect().bottom > hh);
  setCols(COLS[(COLS.indexOf(cols) + 1) % COLS.length]);
  if (first) scrollTo({ top: first.getBoundingClientRect().top + scrollY - hh, behavior: 'instant' });
  savePrefs();
};

// After select.js has run: opening a folder closes its sheets and clears its selection
addEventListener('DOMContentLoaded', () => openFolder(urlFolder(), { history: 'replace', scan: false }));
