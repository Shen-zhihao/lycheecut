/** 分析和正式处理共享路径规划；缓存按用途隔离，正式输出不会取低清分析文件。 */
const {probeSource}=require('./analysis-video.cjs');
async function prepareEditedSource(file,options={}){return require('./prepared-media.cjs').prepareMedia(file,{...options,purpose:options.purpose||'export'});}
module.exports={probeSource,prepareEditedSource};
