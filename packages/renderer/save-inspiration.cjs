// Invoked by the desktop save dialog. The signed media address travels on stdin.
const {transferBody} = require('./import-output.cjs');

function mediaAddress(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) throw Error('无效的素材地址');
  return url;
}

async function saveMedia(input) {
  let target = mediaAddress(input.url);
  const signal = AbortSignal.timeout(600000);
  for (let hop = 0; hop <= 4; hop++) {
    const response = await fetch(target, {redirect:'manual', credentials:'omit', signal});
    if ([301,302,303,307,308].includes(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get('location');
      if (!location) break;
      target = mediaAddress(new URL(location,target));
      continue;
    }
    if (!response.ok || response.headers.get('content-type')?.startsWith('text/')) {
      await response.body?.cancel();
      throw Object.assign(Error('素材服务未返回文件'),{saveExit:response.ok?2:response.status===403||response.status===404?3:4});
    }
    const length = response.headers.get('content-length');
    const size = length && !response.headers.has('content-encoding') ? Number(length) : null;
    await transferBody(response.body, input.path, input.sha256 || null, size, Number.MAX_SAFE_INTEGER);
    return;
  }
  throw Error('素材下载重定向无效');
}

if (require.main === module) {
  (async () => {
    let input = '';
    for await (const chunk of process.stdin) {
      input += chunk;
      if (input.length > 32768) throw Error();
    }
    await saveMedia(JSON.parse(input));
  })().catch(error=>{ process.exitCode=error.saveExit||(['EACCES','EPERM','ENOSPC','EEXIST'].includes(error.code)?5:1); });
}
