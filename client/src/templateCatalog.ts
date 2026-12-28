import type {CatalogTemplate, TemplateSelection} from './templates';

export function templateCatalogEntries(items: CatalogTemplate[] | null, history: TemplateSelection[] = []): TemplateSelection[] {
  const published = (items ?? []).filter(item => item.enabled);
  const ids = new Set(published.map(item => item.id));
  const entries: TemplateSelection[] = published.map(item => ({id: item.id, hash: item.active_hash, manifest: {...item.manifest, name: item.name}}));
  const versions = new Set(entries.map(item => JSON.stringify([item.id, item.hash])));
  for (const item of history) {
    const key = JSON.stringify([item.id, item.hash]);
    if (ids.has(item.id) && !versions.has(key)) {
      entries.push(item);
      versions.add(key);
    }
  }
  return entries;
}
