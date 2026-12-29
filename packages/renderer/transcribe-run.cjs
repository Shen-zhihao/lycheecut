const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { runTranscribe } = require('./transcribe.cjs');

const ROOT = path.resolve(__dirname, '../..');
const WORK = path.resolve(process.env.LIKEAI_WORK_DIR || path.join(ROOT, 'runtime', 'renderer'));

async function runTranscribeJob(job, { signal, emit = () => {} } = {}) {
  const directory = path.join(
    WORK,
    'transcribe',
    `${new Date().toISOString().replace(/[-:.]/g, '')}-${crypto.randomBytes(3).toString('hex')}`
  );
  fs.mkdirSync(directory, { recursive: true });
  try {
    const result = await runTranscribe({
      file: job.asset.path,
      language: job.options.language,
      terms: job.options.terms,
      dialect: job.options.dialect,
      workDir: directory,
      signal,
      report: (value) => emit('progress', value),
    });
    emit('transcript', result);
    return result;
  } finally {
    try {
      fs.rmSync(directory, { recursive: true, force: true });
    } catch {}
  }
}

module.exports = { runTranscribeJob };
