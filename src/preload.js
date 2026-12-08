const { contextBridge, ipcRenderer } = require('electron');
const i = (c) => (...a) => ipcRenderer.invoke(c, ...a);
contextBridge.exposeInMainWorld('api', {
  root: i('root'), pickRoot: i('pick-root'), list: i('list'), read: i('read'), write: i('write'), exists: i('exists'),
  getSettings: i('settings-get'), setSettings: i('settings-set'), ai: i('ai'), minimize: i('minimize')
});
