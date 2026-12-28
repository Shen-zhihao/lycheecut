import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const sourceURL = 'https://docs.volcengine.com/docs/doubao-voice/tone-list-3?lang=zh';
const sha256 = value => createHash('sha256').update(value).digest('hex');

// Read only the public document's JSON data. Never execute page scripts.
export function extractCatalog(html, fetchedAt = new Date().toISOString()) {
  const script = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)]
    .map(match => match[1]).find(body => body.trim().startsWith('window._ROUTER_DATA = '));
  if (!script) throw new Error('Official document state is missing.');
  const state = JSON.parse(script.slice(script.indexOf('{'), script.lastIndexOf('}') + 1));
  const document = Object.values(state.loaderData || {}).find(value => value?.curDoc?.DocumentCode === 'tone-list-3')?.curDoc;
  if (!document?.Content || !document.SourceVersionID) throw new Error('Official document identity or revision is missing.');
  const zones = JSON.parse(document.Content).data;
  if (!zones?.['0']?.ops) throw new Error('Official document body is missing.');
  const text = zone => {
    if (!zone?.ops) throw new Error('Table cell is missing.');
    return zone.ops.filter(op => !(op.insert === '*' && op.attributes?.lmkr))
      .map(op => typeof op.insert === 'string' ? op.insert : '').join('').trim();
  };
  const entries = new Map(), tables = [];
  let section = '', heading = '', readingHeading = false, notes = '';
  for (const op of zones['0'].ops) {
    if (op.attributes?.heading === 'h2') { readingHeading = true; heading = ''; }
    if (typeof op.insert === 'string' && !(op.insert === '*' && op.attributes?.lmkr)) {
      if (readingHeading) {
        heading += op.insert;
        if (op.insert.includes('\n')) { section = heading.trim(); readingHeading = false; }
      }
      notes += op.insert;
    }
    if (!op.attributes?.aceTable) continue;
    const [rowKey, columnKey] = op.attributes.aceTable.split(' ');
    const rows = zones[rowKey]?.ops.map(item => item.insert.id), columns = zones[columnKey]?.ops.map(item => item.insert.id);
    if (!rows?.length || !columns?.length) throw new Error('Official table structure is missing.');
    const cells = rows.map(row => columns.map(column => text(zones[`x${row}x${column}`])));
    const headers = cells[0];
    if (headers.filter(header => header === 'voice_type').length !== 1 || !headers.includes('音色名称'))
      throw new Error('Official voice table headers changed.');
    const group = section.includes('端到端') ? 'realtime' : section.includes('2.0') ? 'tts-2.0' : section.includes('1.0') ? 'tts-1.0' : '';
    if (!group) throw new Error('Official voice table model section is unknown.');
    const tableIndex = tables.length;
    tables.push({ section, group, rows: cells.length - 1, headers });
    for (const [index, values] of cells.slice(1).entries()) {
      const fields = Object.fromEntries(headers.map((header, column) => [header, values[column]]));
      const voiceType = fields.voice_type.trim(), name = fields['音色名称'].trim();
      if (!/^[A-Za-z][A-Za-z0-9_-]{1,255}$/.test(voiceType) || !name) throw new Error(`Invalid voice row ${tableIndex}:${index + 1}.`);
      const key = `volcengine:${group}:${voiceType}`;
      const entry = entries.get(key) || {
        id: key, provider: 'volcengine', origin: 'builtin', voice_type: voiceType, name,
        model_group: group, resource_id: group === 'tts-2.0' ? 'seed-tts-2.0' : group === 'tts-1.0' ? 'seed-tts-1.0' : null,
        tts_2_compatible: group === 'tts-2.0', permission_status: 'not_verified',
        display_names: [], scene_labels: [], language_descriptions: [], capabilities: [], special_tags: [], remarks: [], variants: [],
      };
      const add = (field, value) => { if (value && !entry[field].includes(value)) entry[field].push(value); };
      add('display_names', name);
      for (const scene of fields['场景'].split(/[,，、]/).map(value => value.trim()).filter(Boolean)) add('scene_labels', scene);
      add('language_descriptions', fields['语种/方言'] || fields['语种']);
      add('capabilities', fields['支持能力'] || fields['支持的情感']);
      add('special_tags', fields['特殊标签']); add('remarks', fields['备注']);
      entry.variants.push({ section, table_index: tableIndex, row_index: index + 1, fields });
      entries.set(key, entry);
    }
  }
  if (tables.length !== 4 || tables.filter(table => table.group === 'tts-2.0').length !== 2)
    throw new Error('Official voice table sections changed; review before importing.');
  const voices = [...entries.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  if (voices.length < 100 || voices.length > 5000) throw new Error('Unexpected voice catalog size.');
  return {
    schema_version: 1, catalog_id: 'volcengine:tone-list-3', provider: 'volcengine',
    source: { url: sourceURL, document_id: document.DocumentID, revision: String(document.SourceVersionID),
      updated_at: document.UpdatedTime, fetched_at: fetchedAt, html_sha256: sha256(html), tables,
      notes: notes.trim(), preview_metadata: 'not_in_source_document' },
    entry_count: voices.length, tts_2_count: voices.filter(voice => voice.tts_2_compatible).length,
    entries_sha256: sha256(JSON.stringify(voices)), entries: voices,
  };
}

async function main() {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) throw new Error('Usage: node scripts/prepare-volc-voice-catalog.mjs <public-document.html> <catalog.json>');
  const catalog = extractCatalog(await fs.readFile(input, 'utf8'));
  await fs.mkdir(path.dirname(output), { recursive: true });
  await fs.writeFile(output, JSON.stringify(catalog, null, 2) + '\n');
  console.log(JSON.stringify({ output, entries: catalog.entry_count, tts_2: catalog.tts_2_count,
    source_rows: catalog.source.tables.reduce((sum, table) => sum + table.rows, 0), sha256: catalog.entries_sha256 }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
