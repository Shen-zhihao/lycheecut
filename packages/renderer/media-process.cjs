const childProcess = require('node:child_process'), fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
function mediaFailure(label, { code, signal, stderr = '', aborted = false } = {}) {
  const reason = aborted ? '已中止' : `失败（退出码 ${code ?? '无'}${signal ? '，信号 ' + signal : ''}）`;
  const error = Object.assign(Error(label + reason), { code: aborted ? 'MEDIA_ABORTED' : 'MEDIA_TOOL_FAILED' });
  error.diagnostic = { tool: label, exit_code: code ?? null, signal: signal || null, stderr: String(stderr).slice(-8000) };
  return error;
}
// 只接收工具报告的输出时间；无数据时不构造百分比。
function progressParser(duration, report = () => {}) {
  let carry = '', lastPercent = -1, lastAt = 0;
  return data => {
    carry += String(data); const rows = carry.split(/[\r\n]/); carry = rows.pop().slice(-2000);
    for (const row of rows) {
      const match = row.match(/^out_time_us=(\d+)$/);
      if (!match || !Number.isFinite(duration) || duration <= 0) continue;
      const percent = Math.min(99.9, Math.max(0, Number(match[1]) / 1e6 / duration * 100)), now = Date.now();
      if (percent > lastPercent && (lastPercent < 0 || now - lastAt >= 250)) { lastPercent = percent; lastAt = now; report(percent); }
    }
  };
}
function createMediaRunner(spawn = childProcess.spawn) {
  return (program, args, { signal, label = '视频处理工具', duration, report, cwd, env, timeoutMs, captureDetails=false } = {}) => new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(mediaFailure(label, { aborted: true })); return; }
    let child;
    try { child = spawn(program, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal, ...(timeoutMs?{timeout:timeoutMs,killSignal:'SIGKILL'}:{}) }); }
    catch { reject(mediaFailure(label)); return; }
    let stdout = '', stderr = '', failed = false; const parse = progressParser(duration, report);
    child.stdout.on('data', data => { parse(data); stdout += data; if (stdout.length > 1024 * 1024) { failed = true; child.kill(); } });
    child.stderr.on('data', data => { stderr = (stderr + data).slice(-8000); });
    child.once('error', () => { failed = true; });
    child.once('close', (code, stoppedBy) => {
      if (code === 0 && !failed && !signal?.aborted) resolve(captureDetails?{stdout,stderr}:stdout);
      else reject(mediaFailure(label, { code, signal: stoppedBy, stderr, aborted: signal?.aborted }));
    });
  });
}
// 最多一份本地工具诊断，不保存凭据、命令行、素材内容或网络响应。
function saveAnalysisDiagnostic(workDir, error, stage, mediaFile) {
  let temp;
  try {
    if (!workDir) return;
    const clean = value => {
      let text = String(value || '').slice(-8000);
      for (const literal of [mediaFile, workDir].filter(Boolean).sort((a, b) => b.length - a.length)) {
        text = text.split(literal).join('[本地文件]'); text = text.split(literal.replace(/\\/g, '/')).join('[本地文件]');
      }
      return text.replace(/Bearer\s+\S+|(?:api[_-]?key|token)\s*[:=]\s*\S+/gi, '[已隐藏]');
    };
    const detail = error.diagnostic || {};
    temp=path.join(workDir, '.analysis-error-'+crypto.randomUUID()+'.tmp');
    fs.writeFileSync(temp, JSON.stringify({ time: new Date().toISOString(), stage,
      code: error.code || 'ANALYSIS_PREPARE', message: clean(error.message), tool: detail.tool || null,
      exit_code: detail.exit_code ?? null, signal: detail.signal || null, stderr: clean(detail.stderr) }, null, 2) + '\n', { mode: 0o600, flag:'wx' });
    fs.renameSync(temp,path.join(workDir,'last-analysis-error.json'));temp=null;
  } catch { /* 诊断写入失败不能覆盖原错误。 */ }
  finally {if(temp){try{fs.unlinkSync(temp);}catch{}}}
}
function saveAnalysisTiming(workDir,value){
 let temp;
 try{
  if(!workDir)return;
  const record={schema_version:1,kind:value.kind,status:value.status,asset_id:value.asset_id||null,started_at:value.started_at,finished_at:value.finished_at,
   elapsed_ms:value.elapsed_ms,prepare_ms:value.prepare_ms,upload_ms:value.upload_ms,stage_ms:value.stage_ms,bytes:value.bytes,duration:value.duration,source_duration:value.source_duration,cache_hit:value.cache_hit,media:value.media};
  temp=path.join(workDir,'.analysis-timing-'+crypto.randomUUID()+'.tmp');
  fs.writeFileSync(temp,JSON.stringify(record,null,2)+'\n',{flag:'wx',mode:0o600});
  fs.renameSync(temp,path.join(workDir,value.kind==='video'?'last-video-analysis-timing.json':'last-image-analysis-timing.json'));temp=null;
 }catch{ /* 诊断记录不阻止用户的素材处理。 */ }
 finally{if(temp){try{fs.unlinkSync(temp);}catch{}}}
}
module.exports = { runMediaTool: createMediaRunner(), createMediaRunner, mediaFailure, progressParser, saveAnalysisDiagnostic, saveAnalysisTiming };
