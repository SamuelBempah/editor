const { app, BrowserWindow, ipcMain, dialog, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

const SETTINGS = () => path.join(app.getPath('userData'), 'settings.json');
const readSettings = () => { try { return JSON.parse(fs.readFileSync(SETTINGS(), 'utf8')); } catch { return {}; } };
const writeSettings = (s) => fs.writeFileSync(SETTINGS(), JSON.stringify(s, null, 2));
const defaultRoot = () => { const p = path.join(app.getPath('documents'), 'EditorProjects'); fs.mkdirSync(p, { recursive: true }); return p; };

let win;
function create() {
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    width: 1280, height: 800, backgroundColor: '#1e1e1e', title: 'Editor',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  win.loadFile(path.join(__dirname, 'index.html'));
}
app.whenReady().then(create);
app.on('window-all-closed', () => app.quit());

const safe = (root, p) => { const full = path.resolve(root, p); if (!full.startsWith(path.resolve(root))) throw new Error('outside workspace'); return full; };

ipcMain.handle('root', () => readSettings().root || defaultRoot());
ipcMain.handle('pick-root', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled) return null;
  const s = readSettings(); s.root = r.filePaths[0]; writeSettings(s); return s.root;
});
ipcMain.handle('list', (_e, root, rel = '') => {
  const dir = safe(root, rel);
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((d) => !['node_modules', '.git'].includes(d.name))
    .map((d) => ({ name: d.name, dir: d.isDirectory() }))
    .sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name));
});
ipcMain.handle('read', (_e, root, rel) => fs.readFileSync(safe(root, rel), 'utf8'));
ipcMain.handle('write', (_e, root, rel, text) => { const f = safe(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return true; });
ipcMain.handle('exists', (_e, root, rel) => fs.existsSync(safe(root, rel)));
ipcMain.handle('settings-get', () => { const s = readSettings(); return { ...s, hasKey: !!s.apiKey }; });
ipcMain.handle('settings-set', (_e, patch) => { const s = { ...readSettings(), ...patch }; writeSettings(s); return true; });
ipcMain.handle('minimize', () => win.minimize());

// ---- AI: returns the code to type, as plain text
const SYS = 'You are a code generator inside an editor. Reply with ONLY the code that should be inserted at the cursor: no markdown fences, no explanations. Match the file language and the existing style. Use 2-space indentation. Do not repeat code that is already in the file.';
async function cogniLogin(email, password) {
  const key = 'AIzaSyCcRES5X4RSjWcRGm5crwuSl6qUKx6aG6Y'; // public Firebase web key used by the Cogni web app
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${key}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true })
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error?.message || 'Cogni sign-in failed');
  return j.idToken;
}
function collectNotes(root) {
  const out = []; let total = 0;
  const walk = (dir, depth) => {
    let items = []; try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const d of items) {
      if (['node_modules', '.git'].includes(d.name)) continue;
      const f = path.join(dir, d.name);
      if (d.isDirectory()) { if (depth < 3) walk(f, depth + 1); }
      else if (/\.md$/i.test(d.name) && total < 24000) {
        try { const t = fs.readFileSync(f, 'utf8').slice(0, 8000); total += t.length; out.push(`--- ${path.relative(root, f)} ---\n${t}`); } catch {}
      }
    }
  };
  walk(root, 0); return out.join('\n\n');
}
ipcMain.handle('ai', async (_e, { root, request, fileName, language, before, after }) => {
  const s = readSettings();
  const notes = root ? collectNotes(root) : '';
  const prompt = `${notes ? 'Project notes (from .md files in the workspace; follow them):\n' + notes + '\n\n' : ''}File: ${fileName} (${language})\n\nCode before cursor:\n${before.slice(-6000)}\n\nCode after cursor:\n${after.slice(0, 2000)}\n\nTask: ${request}`;
  try {
    if (s.provider === 'anthropic') {
      if (!s.apiKey) throw new Error('Add your API key in Settings (gear icon).');
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': s.apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: s.model || 'claude-sonnet-5-5', max_tokens: 4096, system: SYS, messages: [{ role: 'user', content: prompt }] })
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error?.message || `AI error ${r.status}`);
      return { text: j.content.map((c) => c.text || '').join('') };
    }
    // default: Cogni (Dwenlite) with your own account
    if (!s.cogniEmail || !s.cogniPassword) throw new Error('Sign in to Cogni in Settings (gear icon).');
    const token = await cogniLogin(s.cogniEmail, s.cogniPassword);
    const r = await fetch('https://us-central1-leumas-decipher-softwares.cloudfunctions.net/homeApi', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: 'chat', messages: [{ role: 'user', content: `${SYS}\n\n${prompt}` }], devices: [] })
    });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `Cogni error ${r.status}`); }
    const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = '', text = '';
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true }); let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const ev = buf.slice(0, i); buf = buf.slice(i + 2);
        if (!ev.startsWith('data:')) continue;
        try { const j = JSON.parse(ev.slice(5)); if (j.error) throw new Error(j.error); if (j.t) text += j.t; } catch (e) { if (e.message && !(e instanceof SyntaxError)) throw e; }
      }
    }
    return { text };
  } catch (e) { return { error: String(e.message || e) }; }
});
