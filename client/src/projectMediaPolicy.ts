// Preview processes may be stopped to open a project; exports and preparation must finish.
export function blocksProjectReplacement(owner: string, renderMode: string) {
  return Boolean(owner && owner !== 'template-demo' && !(owner === 'editor' && renderMode === 'preview'));
}
