const assert=require('node:assert/strict');
const path=require('node:path');
const {folderFrames,MAX_FOLDERS}=require('../../desktop/electron/folder-selection.cjs');
const root=path.resolve(__dirname,'..','..');
const frame={type:'native.result',action:'folder.choose',requestId:'0'.repeat(64),sessionId:'1'.repeat(64)};
for(const count of [1,3,MAX_FOLDERS]){
  const paths=Array.from({length:count},(_,index)=>path.join(root,'带 空格的文件夹'.repeat(6),String(index)));
  const frames=folderFrames(frame,paths);
  for(const entry of frames)assert.ok(Buffer.byteLength(JSON.stringify({v:2,...entry}))<=8192);
  if(count<4)assert.deepEqual(frames,[{...frame,paths}]);
  else {
    assert.ok(frames.length>2);
    const end=frames.pop();
    assert.equal(end.folderCount,count);
    frames.forEach((part,index)=>{
      assert.equal(part.type,'folder.part');
      assert.equal(part.selectionId,end.selectionId);
      assert.equal(part.index,index);
    });
    assert.deepEqual(frames.flatMap(f=>f.paths),paths);
  }
}
for(const invalid of [[],['relative'],[null],Array(MAX_FOLDERS+1).fill(root),[root+'\0'],[root+'甲'.repeat(2900)]]){
  assert.throws(()=>folderFrames(frame,invalid));
}
console.log('PASS: native multi-selection, long Unicode paths, frame limits and invalid input.');
