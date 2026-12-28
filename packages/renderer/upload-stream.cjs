const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');

// Count completed request writes, not file reads. Completion still requires the
// relay's response: sending all bytes is not confirmation of platform receipt.
function uploadFile(target, file, { headers, signal, report, stage, total, prefix, suffix }) {
  return new Promise((resolve, reject) => {
    const body = fs.createReadStream(file);
    let answered = false, sent = 0, last = 0;
    const request = (target.protocol === 'https:' ? https : http).request(target, { method: 'POST', headers, signal }, response => {
      answered = true; body.destroy(); resolve(response);
    });
    const fail = error => { body.destroy(); if(!answered){request.destroy(); reject(error);} };
    request.once('error', fail);
    void (async () => {
      if(prefix)await new Promise((done,failWrite)=>request.write(prefix,error=>error?failWrite(error):done()));
      for await (const chunk of body) {
        if (answered) break;
        await new Promise((done, failWrite) => request.write(chunk, error => error ? failWrite(error) : done()));
        sent += chunk.length;
        const now = Date.now();
        if (now - last >= 250 || sent === total) { last = now; report({ stage, bytes_sent: sent, total_bytes: total }); }
      }
      if (!answered) { request.end(suffix); report({ stage: 'upload-confirming', bytes_sent: sent, total_bytes: total }); }
    })().catch(fail);
  });
}
module.exports = { uploadFile };
