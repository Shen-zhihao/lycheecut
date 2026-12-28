/** Mach-O头的只读架构校验；不运行候选二进制，也不依赖Rosetta。 */
export function machoArchitectures(bytes){
 if(bytes.length<12)throw Error('Mach-O文件过短');
 const be=bytes.readUInt32BE(0),le=bytes.readUInt32LE(0),cpuName=n=>n===0x01000007?'x64':n===0x0100000c?'arm64':null;
 if([0xfeedfacf,0xfeedface].includes(le))return [cpuName(bytes.readUInt32LE(4))].filter(Boolean);
 if([0xfeedfacf,0xfeedface].includes(be))return [cpuName(bytes.readUInt32BE(4))].filter(Boolean);
 const big=[0xcafebabe,0xcafebabf].includes(be),little=[0xcafebabe,0xcafebabf].includes(le);if(!big&&!little)throw Error('文件不是Mach-O');
 const read=off=>big?bytes.readUInt32BE(off):bytes.readUInt32LE(off),magic=big?be:le,count=read(4),stride=magic===0xcafebabf?32:20;
 if(count<1||count>16||bytes.length<8+count*stride)throw Error('Mach-O通用架构头无效');
 return [...new Set(Array.from({length:count},(_,i)=>cpuName(read(8+i*stride))).filter(Boolean))];
}
