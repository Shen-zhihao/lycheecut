import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {prepareMacMlt} from './prepare-mlt-macos.mjs';
// Select only native MLT modules used by the timeline, with their PE import closure.
// This reads binaries; it never launches Shotcut or renders media.
function imports(file) {
 const b=fs.readFileSync(file),pe=b.readUInt32LE(0x3c),optional=pe+24;
 if(b.toString('ascii',0,2)!=='MZ'||b.readUInt16LE(pe+4)!==0x8664||b.readUInt16LE(optional)!==0x20b)throw Error('MLT 组件不是 x64 PE');
 const sections=[];for(let i=0,p=optional+b.readUInt16LE(pe+20);i<b.readUInt16LE(pe+6);i++,p+=40)sections.push({va:b.readUInt32LE(p+12),size:Math.max(b.readUInt32LE(p+8),b.readUInt32LE(p+16)),offset:b.readUInt32LE(p+20)});
 const offset=rva=>{const s=sections.find(s=>rva>=s.va&&rva<s.va+s.size);if(!s)throw Error('PE 地址无效');return rva-s.va+s.offset;};
 const string=rva=>{const start=offset(rva),end=b.indexOf(0,start);return b.toString('ascii',start,end);};const names=[];
 const table=b.readUInt32LE(optional+120);if(table)for(let p=offset(table);b.readUInt32LE(p)||b.readUInt32LE(p+12);p+=20)names.push(string(b.readUInt32LE(p+12)));
 const delay=b.readUInt32LE(optional+112+13*8);if(delay)for(let p=offset(delay);b.readUInt32LE(p)||b.readUInt32LE(p+4);p+=32)names.push(string(b.readUInt32LE(p+4)));
 return names;
}
export function prepareMlt(root,destination) {
 if(process.platform==='darwin')return prepareMacMlt(root,destination);
 const source=process.env.LIKEAI_MLT_SOURCE||path.join(root,'runtime/toolchain/mlt/26.9.27/Shotcut');
 if(process.platform!=='win32')throw Error('macOS MLT 资源需在 Mac 构建机提供并核验，当前只交付 Windows');
 const archive=path.join(root,'runtime/toolchain/mlt/shotcut-win64-26.9.27.zip');
 const expected='1f8c50ce7b125a2f0dcb60777b358e86baf03b8515982612b6adae10a83d93a5';
 if(!fs.existsSync(archive)||crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex')!==expected)throw Error('MLT 官方运行资源缓存缺失或摘要不符');
 const modules=['core','avformat','xml','plus','normalize','resample','rubberband'],target=path.join(destination,'mlt');
 const entries=new Map(fs.readdirSync(source).filter(n=>n.endsWith('.dll')).map(n=>[n.toLowerCase(),n]));
 const todo=['melt.exe',...modules.map(m=>`lib/mlt/libmlt${m}.dll`)],done=new Set();
 while(todo.length){const name=todo.pop();if(done.has(name))continue;done.add(name);const file=path.join(source,name);if(!fs.existsSync(file))throw Error('缺少 MLT 组件 '+name);
  for(const dll of imports(file)){const local=entries.get(dll.toLowerCase());if(local)todo.push(local);else if(!/^api-ms-win-|^ext-ms-win-/i.test(dll)&&!fs.existsSync(path.join(process.env.SystemRoot||'C:/Windows','System32',dll)))throw Error('缺少运行库 '+dll);}
  fs.mkdirSync(path.dirname(path.join(target,name)),{recursive:true});fs.copyFileSync(file,path.join(target,name));
 }
 fs.cpSync(path.join(source,'share/mlt'),path.join(target,'share/mlt'),{recursive:true});
 const licenses=path.join(target,'licenses');fs.mkdirSync(licenses,{recursive:true});
 for(const name of ['COPYING.txt','LICENSE'])fs.copyFileSync(path.join(source,name),path.join(licenses,'upstream-'+name));
 for(const name of ['COPYING','GPL','GPLv2','GPLv3','LGPL']){const file=path.join(root,'runtime/toolchain/mlt/licenses',name);if(!fs.existsSync(file)&&['COPYING','GPL'].includes(name))throw Error('缺少 MLT 许可文本 '+name);if(fs.existsSync(file))fs.copyFileSync(file,path.join(licenses,name));}
 fs.writeFileSync(path.join(licenses,'SOURCE-NOTICE.txt'),`MLT runtime, extracted without modification from the official Shotcut 26.9.27 Windows x64 build.\nDistribution SHA256: ${expected}\nOnly melt and core/avformat/xml/plus/normalize/resample/rubberband modules and their native dependencies are included. Shotcut UI is not included.\nMLT framework and modules have different licenses; this is not an LGPL-only bundle. melt and normalize include GPL code, and the FFmpeg codec build also includes GPL components.\nOriginal binary and source release: https://github.com/mltframework/shotcut/releases/tag/v26.9.27\nMLT source: https://github.com/mltframework/mlt\nDependency build recipes and source versions: https://github.com/mltframework/shotcut/tree/v26.9.27/scripts\nUse within the company. Any redistribution outside the company must also supply corresponding source and build scripts for all included copyleft binaries under their respective licenses.\n`);
 return {distribution:'Shotcut 26.9.27',archive_sha256:expected,modules,files:done.size};
}
