// 为本机工程同步生成稳定的安装标识。LycheeCut 不关联荔壳 Agent 或远程对话。
export function localInstallationId() {
  const key = 'lycheecut.editor.installation';
  const saved = localStorage.getItem(key);
  if (saved && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(saved))
    return saved;
  const created = crypto.randomUUID();
  localStorage.setItem(key, created);
  if (localStorage.getItem(key) !== created) throw Error('无法保存本机标识。');
  return created;
}
