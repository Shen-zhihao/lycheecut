const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { loadManifest, parameterValues, resolveTemplateCanvas } = require('./catalog.cjs');
const {normalizeEditing}=require('./runtime/editing.js');
const RENDERER_VERSION = '0.1.0';
// 页面上限不等于实际并行数；均衡/快速都按实测选页数，CPU预算由profile分别约束。
const PROFILE_WORKERS = { light:1, balanced:6, fast:8 };
function plain(value) { return value && typeof value === 'object' && !Array.isArray(value); }
function readJob(filename, {preview = false} = {}) {
  const jobPath = fs.realpathSync(filename);
  const stat = fs.statSync(jobPath);
  if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error('任务文件无效或超过 2 MiB');
  const job = JSON.parse(fs.readFileSync(jobPath, 'utf8').replace(/^\uFEFF/, ''));
  return validateJob(job, {preview});
}
function validateJob(job, {preview = false} = {}) {
  if (job?.kind === 'transcribe') return validateTranscribeJob(job);
  if (job?.kind === 'talking-concat') return validateConcatJob(job, {preview});
  if (!plain(job) || job.schema_version !== 1) throw new Error('不支持的合成任务版本');
  const manifest = loadManifest(job.template_id, job.template_directory);
  const demo = job.preview_demo === true;
  if (demo && (!preview || Object.keys(job.assets || {}).length)) throw new Error('模板演示仅支持无素材独立预览，禁止导出');
  if (demo) job = { ...job, params: require('./template-demo.cjs').demoParams(manifest) };
  if (job.renderer_version !== RENDERER_VERSION) throw new Error('渲染器版本与任务不匹配');
  if (!plain(job.assets) || Object.keys(job.assets).length > 16) throw new Error('素材绑定无效');
  if (!demo && manifest.duration?.mode === 'slot' && !job.assets[manifest.duration.slot]) throw new Error('请选择模板所需的主视频');
  const assets = {};
  for (const [id, asset] of Object.entries(job.assets)) {
    const slot = manifest.slots.find(s => s.id === id);
    if (!slot || !/^[a-z][a-z0-9_]{0,31}$/.test(id) || !plain(asset) || typeof asset.path !== 'string' || !path.isAbsolute(asset.path)) throw new Error('素材必须使用已声明槽位及本地绝对路径');
    if (!(slot.kind === 'media' ? ['video','image'] : [slot.kind]).includes(asset.kind)) throw new Error('素材类型不符合槽位要求');
    if (asset.sha256 !== undefined && !/^[a-fA-F0-9]{64}$/.test(asset.sha256)) throw new Error('素材 SHA-256 无效');
    const file = fs.realpathSync(asset.path);
    if (!fs.statSync(file).isFile()) throw new Error('素材不是普通文件');
    checkContainer(file,asset.kind);
    assets[id] = {path:file, kind:asset.kind, ...(asset.sha256 ? {sha256:asset.sha256.toLowerCase()} : {})};
  }
  if (!plain(job.params)) throw new Error('模板参数必须为 JSON 对象');
  // Empty content cards are valid for manual video preview/export. AI result
  // validation separately requires generated scene content.
  const params = parameterValues(manifest, job.params, { requireContent: job.template_id !== 'pip-lineart' });
  if (job.template_id === 'pip-lineart') {
  let scenes = params.scenes;
  if (typeof scenes === 'string') scenes = JSON.parse(scenes);
  if (!Array.isArray(scenes) || scenes.length > 1000) throw new Error('场景时间轴须为数组，最多 1000 项');
  if (scenes.some(scene => !plain(scene) || !Number.isFinite(scene.start) || !Number.isFinite(scene.end) || scene.start < 0 || scene.end <= scene.start || scene.end > 3600)) throw new Error('场景起止时间须有效且在一小时内');
  for (const scene of scenes) {
    if (scene.media && !assets[scene.media]) throw new Error('缺少场景引用的素材：' + scene.media);
  }
  params.scenes = scenes;
  }
  const options = job.options || {};
  if (!plain(options) || options.subtitles !== undefined && typeof options.subtitles !== 'boolean') throw new Error('字幕选项必须为布尔值');
  if (options.watermark !== undefined && !plain(options.watermark)) throw new Error('水印选项无效');
  if (Object.values(options.watermark || {}).some(value => value !== false)) throw new Error('当前本地渲染器仅支持关闭水印');
  const profile = options.profile || 'balanced';
  if (!Object.hasOwn(PROFILE_WORKERS, profile)) throw new Error('未知资源档位');
  params.subtitles_enabled = demo ? job.template_id === 'word-captions' : options.subtitles === true;
  const output = job.output || {};
  const resolvedCanvas = resolveTemplateCanvas(manifest, params);
  if (!preview && (!plain(output) || typeof output.path !== 'string' || !path.isAbsolute(output.path) || path.extname(output.path).toLowerCase() !== '.mp4')) throw new Error('输出须为 MP4 文件绝对路径');
  if (Object.entries(resolvedCanvas).some(([key, value]) => output[key] !== undefined && output[key] !== value)) throw new Error('输出规格与模板画幅不符');
  if (!preview && fs.existsSync(output.path)) throw new Error('输出文件已存在，请另选文件名');
  const resumeFrom = job.resume_from;
  if (resumeFrom !== undefined) {
    if (preview) throw new Error('预览不支持续渲');
    if (typeof resumeFrom !== 'string' || !path.isAbsolute(resumeFrom) || !fs.existsSync(resumeFrom) || !fs.statSync(resumeFrom).isDirectory()) throw new Error('续渲任务路径无效');
  }
  return {schema_version:1, resume_from:resumeFrom, editing:normalizeEditing(job.editing),preview_demo:demo, template_id:job.template_id, template_directory:job.template_directory, renderer_version:RENDERER_VERSION, assets, params, output:{...output,...resolvedCanvas}, options:{subtitles:params.subtitles_enabled,watermark:{display:false,metadata:false},profile}};
}
async function verifyAssets(assets) {
  for (const [id, asset] of Object.entries(assets)) {
    if (!asset.sha256) continue;
    const hash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(asset.path)) hash.update(chunk);
    if (hash.digest('hex') !== asset.sha256) throw new Error('素材在任务保存后发生变化：' + id);
  }
}
function checkContainer(filename,kind) {
  const header=Buffer.alloc(16);
  const fd=fs.openSync(filename,'r');
  try {fs.readSync(fd,header,0,16,0);} finally {fs.closeSync(fd);}
  const ascii=(start,end)=>header.toString('ascii',start,end);
  const png=header.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  const jpeg=header[0]===255 && header[1]===216 && header[2]===255;
  const gif=['GIF87a','GIF89a'].includes(ascii(0,6));
  const webp=ascii(0,4)==='RIFF' && ascii(8,12)==='WEBP';
  const video=ascii(4,8)==='ftyp' || header.subarray(0,4).equals(Buffer.from([26,69,223,163])) || ascii(0,4)==='RIFF' && ascii(8,12)==='AVI ';
  const audio = ascii(0,3)==='ID3' || header[0]===255 && (header[1]&224)===224 || ascii(0,4)==='fLaC' || ascii(0,4)==='OggS' || ascii(0,4)==='RIFF' && ascii(8,12)==='WAVE' || ascii(4,8)==='ftyp';
  if (kind==='video' ? !video : kind==='audio' ? !audio : !(png||jpeg||gif||webp)) throw new Error('不支持的本地素材格式');
}
module.exports = { readJob, validateJob, verifyAssets, RENDERER_VERSION, PROFILE_WORKERS };

function validateTranscribeJob(job) {
  if (job.schema_version !== 1) throw new Error('不支持的转写任务版本');
  const asset = job.asset;
  if (!plain(asset) || typeof asset.path !== 'string' || !path.isAbsolute(asset.path)) throw new Error('转写素材路径无效');
  let file;
  try { file = fs.realpathSync(asset.path); } catch { throw new Error('转写素材不存在或不可读取'); }
  if (!fs.statSync(file).isFile()) throw new Error('转写素材不是普通文件');
  const kind = asset.kind === 'audio' ? 'audio' : 'video';
  checkContainer(file, kind);
  const language = String(job.options?.language ?? 'auto');
  if (!/^(auto|[a-z]{2,3}(?:-[a-z]{2})?)$/i.test(language)) throw new Error('转写语言无效');
  return { schema_version: 1, kind: 'transcribe', asset: { path: file, kind }, options: { language } };
}

function validateConcatJob(job, {preview = false} = {}) {
  if (preview) throw new Error('普通拼接不支持模板预览，请直接导出');
  if (job.schema_version !== 1 || (job.renderer_version && job.renderer_version !== RENDERER_VERSION)) throw new Error('不支持的合成任务版本');
  const clips = Array.isArray(job.clips) ? job.clips : Object.entries(job.assets || {}).sort(([a],[b])=>Number(a.slice(4))-Number(b.slice(4))).map(([id,asset])=>{
    if (!/^clip([1-9][0-9]?|100)$/.test(id) || asset.kind !== 'video') throw new Error('口播拼接素材槽位无效');
    return asset;
  });
  if (!clips.length || clips.length > 100) throw new Error('拼接需要 1～100 个片段');
  const assets = {};
  clips.forEach((clip,i)=>{
    if (!plain(clip) || typeof clip.path !== 'string' || !path.isAbsolute(clip.path)) throw new Error('片段路径无效');
    const filename = fs.realpathSync(clip.path);
    if (!fs.statSync(filename).isFile()) throw new Error('片段不是普通文件');
    checkContainer(filename,'video');
    if (clip.sha256 !== undefined && !/^[a-f0-9]{64}$/i.test(clip.sha256)) throw new Error('片段校验值无效');
    assets['clip'+(i+1)] = {path:filename,kind:'video',...(clip.sha256?{sha256:clip.sha256.toLowerCase()}:{})};
  });
  const options=job.options || {};
  if (!plain(options) || (options.subtitles !== undefined && options.subtitles !== false) || (options.watermark !== undefined && !plain(options.watermark)) || Object.values(options.watermark || {}).some(value=>value!==false)) throw new Error('普通口播拼接暂不支持开启字幕或水印');
  const aspectRatio=job.aspect_ratio || '3:4';
  const transitionSeconds=job.transition_seconds??0;if(typeof transitionSeconds!=='number'||!Number.isFinite(transitionSeconds)||transitionSeconds<0||transitionSeconds>2)throw new Error('叠化时长须为 0～2 秒');
  if (!['3:4','4:3','9:16','16:9'].includes(aspectRatio)) throw new Error('口播画幅无效');
  if (!plain(job.output) || typeof job.output.path !== 'string' || !path.isAbsolute(job.output.path) || path.extname(job.output.path).toLowerCase() !== '.mp4' || fs.existsSync(job.output.path)) throw new Error('请选择未使用的 MP4 输出路径');
  return {...job,assets,clips:Object.values(assets),aspect_ratio:aspectRatio,options};
}
