'use strict';
const path=require('node:path');
// Mirror the private backend's download_limit for both Windows intake paths.
const MIB=1024*1024;
const MAX_BATCH_BYTES=512*MIB;
const MAX_SESSION_BYTES=2*MAX_BATCH_BYTES;
function downloadLimit(name){
  const ext=path.extname(name).toLowerCase();
  if(['.zip','.7z','.rar'].includes(ext))return MAX_BATCH_BYTES;
  return (ext==='.sup'?256:8)*MIB;
}
module.exports={MIB,MAX_BATCH_BYTES,MAX_SESSION_BYTES,downloadLimit};
