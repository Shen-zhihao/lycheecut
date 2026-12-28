const fs = require('node:fs');
const crypto = require('node:crypto');
const { uploadFile } = require('./upload-stream.cjs');
const { outputEndpoint } = require('./import-output.cjs');

const communityUploadLimit = 100 * 1024 * 1024;

async function execute({ base, file, token, community_output_id: communityOutputId }, report) {
  const target = outputEndpoint(base, 'source');
  const apiPath = target.pathname.replace(/\/assets\/source\/content$/, '');
  const stat = fs.statSync(file);
  if (!stat.isFile() || !stat.size) throw Error('本地成片不可用');
  let contentType = 'video/mp4';
  let contentLength = stat.size;
  let prefix;
  let suffix;
  if (communityOutputId !== undefined) {
    if (typeof communityOutputId !== 'string' || !/^local_[a-f0-9]{32}$/.test(communityOutputId)) {
      throw Error('本地成片标识无效');
    }
    if (stat.size > communityUploadLimit) throw Error('社区上传的成片不能超过 100 MiB。');
    target.pathname = apiPath + '/library/finished-outputs/' + communityOutputId + '/community';
  } else {
    target.pathname = apiPath + '/tools/upscale/upload';
    const boundary = 'LikeAI' + crypto.randomUUID().replaceAll('-', '');
    prefix = Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="output.mp4"\r\nContent-Type: video/mp4\r\n\r\n');
    suffix = Buffer.from('\r\n--' + boundary + '--\r\n');
    contentType = 'multipart/form-data; boundary=' + boundary;
    contentLength += prefix.length + suffix.length;
  }

  const response = await uploadFile(target, file, {
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': contentType,
      'Content-Length': String(contentLength),
    },
    signal: AbortSignal.timeout(1800000),
    report,
    stage: 'uploading-video',
    total: stat.size,
    prefix,
    suffix,
  });
  let raw = '';
  response.setEncoding('utf8');
  for await (const chunk of response) {
    raw += chunk;
    if (raw.length > 1000000) throw Error('成片上传响应过大');
  }
  let result;
  try {
    result = JSON.parse(raw);
  } catch {
    throw Error('无法读取成片上传响应，请查看最新状态。');
  }
  if (response.statusCode < 200 || response.statusCode >= 300) {
    throw Error(result?.error?.message || '成片上传未完成');
  }
  return result;
}

if (require.main === module) {
  let input = '';
  const emit = event => process.stdout.write(JSON.stringify(event) + '\n');
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    input += chunk;
    if (input.length > 16000) process.exit(1);
  });
  process.stdin.on('end', () => {
    Promise.resolve()
      .then(() => execute(JSON.parse(input), emit))
      .then(result => emit({ result }))
      .catch(error => emit({ error: error.message }));
  });
}

module.exports = { execute };
