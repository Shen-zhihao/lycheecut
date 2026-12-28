// 开发目录直接读取 TS，安装包使用同一份剪辑核心转译出的 JS。
'use strict';

const fs = require('node:fs');
const path = require('node:path');

function shared(name) {
  const file = path.resolve(__dirname, '../editor-core/src', name);
  return require(file + (fs.existsSync(file + '.js') ? '.js' : '.ts'));
}

module.exports = { shared };
