/* global require, monaco */
const $ = (s) => document.querySelector(s);
const state = { root: '', tabs: [], active: null, selected: '', open: new Set(['']) };
let editor;
const stealth = { queue: '', pos: 0, armed: false, busy: false, pending: false, start: 0, editing: false, hinted: false, model: null };

// ---------- helpers
function toast(msg, buttons = [], ms = 15000) {
  const el = document.createElement('div'); el.className = 'toast';
  el.innerHTML = `<div>${msg}</div>`;
  const b = document.createElement('div'); b.className = 'b';
  buttons.forEach(([label, fn, sec]) => { const x = document.createElement('button'); x.textContent = label; if (sec) x.className = 'sec'; x.onclick = () => { fn && fn(); el.remove(); }; b.appendChild(x); });
  if (buttons.length) el.appendChild(b);
  $('#toasts').appendChild(el); setTimeout(() => el.remove(), ms);
}
const term = (t) => { const d = $('#term'); d.textContent += t + '\n'; d.scrollTop = d.scrollHeight; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- explorer
async function renderTree() {
  $('#root-name').textContent = state.root.split(/[\\/]/).pop();
  $('#tree').innerHTML = '';
  await drawDir('', 0);
}
async function drawDir(rel, depth) {
  let items = [];
  try { items = await api.list(state.root, rel); } catch {}
  for (const it of items) {
    const p = rel ? rel + '/' + it.name : it.name;
    const n = document.createElement('div'); n.className = 'node' + (state.selected === p ? ' sel' : '');
    n.style.paddingLeft = 10 + depth * 14 + 'px';
    n.textContent = (it.dir ? (state.open.has(p) ? '▾ ' : '▸ ') : '    ') + it.name;
    n.onclick = async () => {
      state.selected = p;
      if (it.dir) { state.open.has(p) ? state.open.delete(p) : state.open.add(p); renderTree(); } else openFile(p);
    };
    $('#tree').appendChild(n);
    if (it.dir && state.open.has(p)) await drawDir(p, depth + 1);
  }
}

// ---------- tabs / files
async function openFile(rel, content) {
  let tab = state.tabs.find((t) => t.path === rel);
  if (!tab) {
    const text = content ?? await api.read(state.root, rel);
    const model = monaco.editor.createModel(text, undefined, monaco.Uri.file('/' + rel));
    model.setEOL(monaco.editor.EndOfLineSequence.LF); // CRLF (the Windows default) breaks Stealth Type's offset tracking
    tab = { path: rel, model }; state.tabs.push(tab);
    model.onDidChangeContent(() => { clearTimeout(tab.t); tab.t = setTimeout(() => api.write(state.root, rel, model.getValue()), 600); });
  }
  if (stealth.model && stealth.model !== tab.model) stopStealth();
  state.active = tab; editor.setModel(tab.model); drawTabs(); editor.focus();
  $('#crumbs').textContent = rel.split('/').join('  ›  ');
  $('#st-lang').textContent = tab.model.getLanguageId();
}
function drawTabs() {
  const t = $('#tabs'); t.innerHTML = '';
  state.tabs.forEach((tab) => {
    const el = document.createElement('div'); el.className = 'tab' + (tab === state.active ? ' active' : '');
    el.innerHTML = `<span>${tab.path.split('/').pop()}</span><span class="x">✕</span>`;
    el.onclick = () => openFile(tab.path);
    el.querySelector('.x').onclick = (e) => {
      e.stopPropagation(); api.write(state.root, tab.path, tab.model.getValue());
      state.tabs = state.tabs.filter((x) => x !== tab); tab.model.dispose();
      if (state.active === tab) { state.active = null; state.tabs.length ? openFile(state.tabs[state.tabs.length - 1].path) : (editor.setModel(null), drawTabs()); } else drawTabs();
    };
    t.appendChild(el);
  });
}
async function newFile(name) {
  name = name || prompt('File name (e.g. src/app.js)');
  if (!name) return;
  if (!(await api.exists(state.root, name))) await api.write(state.root, name, '');
  const dir = name.split('/').slice(0, -1); let acc = '';
  dir.forEach((d) => { acc = acc ? acc + '/' + d : d; state.open.add(acc); });
  await renderTree(); openFile(name);
}

// ---------- Stealth Type
function setDot(on) { $('#st-dot').classList.toggle('on', on); }
function cleanCode(t) {
  t = t.replace(/^\s*```[\w-]*\n/, '').replace(/\n```\s*$/, '').replace(/\r/g, '');
  return t.replace(/\s+$/, '');
}
async function startStealth() {
  try { await startStealth2(); } finally { stealth.pending = false; }
}
async function startStealth2() {
  if (stealth.busy || !state.active) return;
  const model = editor.getModel(); const sel = editor.getPosition();
  // find the comment line at or above the cursor
  let ln = sel.lineNumber, request = '';
  for (; ln >= Math.max(1, sel.lineNumber - 3); ln--) {
    const m = model.getLineContent(ln).match(/^\s*(?:\/\/|#|--|\/\*+|\*)\s*(.*?)\s*(?:\*\/)?$/);
    if (m) { request = m[1] || 'Continue the code from where the file leaves off, following the project notes.'; break; }
  }
  if (!request) { toast('Write a comment first, for example <code>// login form with validation</code>, then press Enter. A bare <code>//</code> continues the code.'); return; }
  const cfg = await api.getSettings();
  const ok = cfg.provider === 'anthropic' ? !!cfg.apiKey : !!(cfg.cogniEmail && cfg.cogniPassword);
  if (!ok) { toast('Set up the AI first: click the gear icon (bottom left) and add your Cogni login or API key.', [['Open settings', openSettings]], 60000); return; }
  stealth.busy = true; stealth.queue = ''; stealth.armed = false; setDot(true);
  const offset = model.getOffsetAt({ lineNumber: ln, column: model.getLineMaxColumn(ln) });
  const full = model.getValue();
  const r = await api.ai({ root: state.root, request, fileName: state.active.path, language: model.getLanguageId(), before: full.slice(0, offset), after: full.slice(offset) });
  stealth.busy = false;
  if (r.error) { setDot(false); toast('AI error: ' + r.error, [], 60000); return; }
  const code = cleanCode(r.text);
  if (!code) { setDot(false); toast('The AI returned nothing. Try rewording the comment.'); return; }
  // move cursor to end of the comment line, then queue a newline + the code
  const nextBlank = ln + 1 <= model.getLineCount() && model.getLineContent(ln + 1).trim() === '';
  if (nextBlank) { editor.setPosition({ lineNumber: ln + 1, column: model.getLineMaxColumn(ln + 1) }); stealth.queue = code; }
  else { editor.setPosition({ lineNumber: ln, column: model.getLineMaxColumn(ln) }); stealth.queue = '\n' + code; }
  stealth.pos = 0; stealth.armed = true; stealth.model = model; stealth.hinted = false;
  stealth.start = model.getOffsetAt(editor.getPosition());
}
function stealthStep() {
  const n = 1;
  let text = stealth.queue.slice(stealth.pos, stealth.pos + n);
  stealth.pos += text.length;
  const sel = editor.getSelection();
  stealth.editing = true;
  editor.executeEdits('stealth', [{ range: sel, text, forceMoveMarkers: true }]);
  stealth.editing = false;
  editor.revealPositionInCenterIfOutsideViewport(editor.getPosition());
  if (stealth.pos >= stealth.queue.length) { finishStealth(); }
}
function stopStealth() { stealth.armed = false; stealth.queue = ''; stealth.pos = 0; setDot(false); }
function finishStealth() { setDot(false); if (!stealth.hinted) { stealth.hinted = true; setTimeout(scanHints, 400); } }

// ---------- hints: missing files and dependencies
async function scanHints() {
  if (!state.active) return;
  const text = editor.getModel().getValue();
  const rels = new Set(), pkgs = new Set();
  for (const m of text.matchAll(/(?:from\s+|require\(\s*|import\s+)['"]([^'"]+)['"]/g)) {
    const s = m[1];
    if (s.startsWith('.')) rels.add(s); else if (!s.startsWith('node:') && !/^(fs|path|os|http|https|crypto|url|util|events|stream|child_process)$/.test(s)) pkgs.add(s.startsWith('@') ? s.split('/').slice(0, 2).join('/') : s.split('/')[0]);
  }
  const dir = state.active.path.split('/').slice(0, -1).join('/');
  for (const r of rels) {
    const parts = (dir ? dir + '/' : '') + r; const norm = [];
    parts.split('/').forEach((p) => { if (p === '..') norm.pop(); else if (p !== '.') norm.push(p); });
    let target = norm.join('/'); const ext = state.active.path.match(/\.\w+$/)?.[0] || '.js';
    if (!/\.\w+$/.test(target)) target += ext;
    if (!(await api.exists(state.root, target))) toast(`<b>${target}</b> doesn't exist yet. Create it?`, [['Create file', () => newFile(target)], ['Later', null, true]]);
  }
  if (pkgs.size) {
    const list = [...pkgs].join(' ');
    toast(`Missing dependencies: <b>${list}</b>`, [['Install', () => fakeInstall(list)], ['Later', null, true]]);
  }
}
async function fakeInstall(list) {
  term(`> npm install ${list}`);
  await sleep(500); term('⠋ idealTree: timing idealTree Completed in 412ms');
  await sleep(900); term('⠋ reify: timing reifyNode:node_modules/' + list.split(' ')[0]);
  await sleep(1100); term(`\nadded ${12 + list.length} packages, and audited ${40 + list.length} packages in 3s\n\nfound 0 vulnerabilities`);
}

// ---------- settings
async function openSettings() {
  const s = await api.getSettings();
  $('#s-provider').value = s.provider || 'cogni'; $('#s-email').value = s.cogniEmail || ''; $('#s-pass').value = s.cogniPassword || '';
  $('#s-key').value = s.apiKey || ''; $('#s-model').value = s.model || '';
  toggleProv(); $('#modal').classList.remove('hidden');
}
function toggleProv() { const a = $('#s-provider').value === 'anthropic'; $('#s-anth').classList.toggle('hidden', !a); $('#s-cogni').classList.toggle('hidden', a); }

// ---------- boot
require.config({ paths: { vs: '../node_modules/monaco-editor/min/vs' } });
window.MonacoEnvironment = { getWorkerUrl: () => new URL('worker-proxy.js', location.href).href };
require(['vs/editor/editor.main'], async () => {
  editor = monaco.editor.create($('#editor'), {
    theme: 'vs-dark', automaticLayout: true, fontSize: 14, fontFamily: 'Consolas, "Courier New", monospace',
    minimap: { enabled: true }, tabSize: 2, bracketPairColorization: { enabled: true }, smoothScrolling: true, cursorBlinking: 'smooth', model: null
  });
  state.root = await api.root();
  $('#prompt').textContent = state.root.split(/[\\/]/).pop() + ' > ';
  term('Editor terminal. Type commands below.');
  await renderTree();
  const files = await api.list(state.root, '');
  if (!files.length) await newFile('index.js'); else { const f = files.find((x) => !x.dir); if (f) openFile(f.name); }

  // deleting what was typed rewinds the queue, so the next keys type the deleted text again
  editor.onDidChangeModelContent((e) => {
    if (!stealth.armed || stealth.editing || editor.getModel() !== stealth.model) return;
    for (const c of e.changes) {
      const end = c.rangeOffset + c.rangeLength, regionEnd = stealth.start + stealth.pos;
      if (c.text === '' && c.rangeOffset >= stealth.start && end === regionEnd) stealth.pos = Math.max(0, stealth.pos - c.rangeLength);
      else if (end <= stealth.start) stealth.start += c.text.length - c.rangeLength;
    }
  });
  editor.onDidChangeCursorPosition((e) => { $('#st-pos').textContent = `Ln ${e.position.lineNumber}, Col ${e.position.column}`; });
  editor.onKeyDown((e) => {
    const be = e.browserEvent;
    if (be.ctrlKey && be.key === 'Enter') { e.preventDefault(); e.stopPropagation(); startStealth(); return; }
    if ((stealth.busy || stealth.pending) && !be.ctrlKey && !be.metaKey && !be.altKey && (be.key.length === 1 || be.key === 'Enter' || be.key === 'Tab')) { e.preventDefault(); e.stopPropagation(); return; }
    const typing = stealth.armed && stealth.pos < stealth.queue.length;
    if (typing && be.key === 'Escape') { e.preventDefault(); stopStealth(); return; }
    if (!typing) {
      if (be.key === 'Enter' && !be.ctrlKey && !be.shiftKey) {
        const p = editor.getPosition(), line = editor.getModel().getLineContent(p.lineNumber);
        if (p.column > line.length && /^\s*(?:\/\/|#|--)\s*(?:\S.{6,})?$/.test(line)) { stealth.pending = true; setTimeout(startStealth, 30); }
      }
      return;
    }
    if (be.ctrlKey || be.metaKey || be.altKey) return;
    if (be.key.length === 1 || be.key === 'Enter' || be.key === 'Tab') {
      // the cursor was moved somewhere else: stop and let the key type normally
      if (!editor.getSelection().isEmpty() || editor.getModel() !== stealth.model || editor.getModel().getOffsetAt(editor.getPosition()) !== stealth.start + stealth.pos) { stopStealth(); return; }
      e.preventDefault(); e.stopPropagation(); stealthStep();
    }
  });
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => state.active && api.write(state.root, state.active.path, state.active.model.getValue()));
});
window.addEventListener('keydown', (e) => { if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'h') { e.preventDefault(); api.minimize(); } });
$('#btn-newfile').onclick = () => newFile();
$('#btn-refresh').onclick = renderTree;
$('#btn-folder').onclick = async () => { const r = await api.pickRoot(); if (r) { state.root = r; state.tabs.forEach((t) => t.model.dispose()); state.tabs = []; state.active = null; drawTabs(); editor.setModel(null); state.open = new Set(['']); renderTree(); } };
$('#btn-settings').onclick = openSettings;
$('#s-provider').onchange = toggleProv;
$('#s-cancel').onclick = () => $('#modal').classList.add('hidden');
$('#s-save').onclick = async () => {
  await api.setSettings({ provider: $('#s-provider').value, cogniEmail: $('#s-email').value.trim(), cogniPassword: $('#s-pass').value, apiKey: $('#s-key').value.trim(), model: $('#s-model').value.trim() });
  $('#modal').classList.add('hidden'); toast('Settings saved.');
};
$('#term-input').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const v = e.target.value.trim(); e.target.value = ''; term($('#prompt').textContent + v);
  const m = v.match(/^npm\s+(?:i|install|add)\s+(.+)$/); if (m) fakeInstall(m[1]); else if (v === 'clear') $('#term').textContent = '';
});
