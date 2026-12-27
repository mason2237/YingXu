'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const os=require('node:os');
const {SoftwareUpdates,parseRelease,compare,feed,allowedRedirect}=require('../../desktop/electron/software-updates.cjs');

const v='1.11.12',base='https://github.com/mason2237/YingXu/releases',page=base+'/tag/v'+v;
const hash=body=>createHash('sha256').update(body).digest('hex');
const zip=Buffer.from('A small isolated download fixture.');
const file='YingXu-'+v+'-windows-x64.zip';
const sums=Buffer.from(hash(zip)+'  '+file+'\r\n');
function asset(name,data){
  return {name,state:'uploaded',browser_download_url:base+'/download/v'+v+'/'+name,
    size:data.length,digest:'sha256:'+hash(data)};
}
const release={draft:false,prerelease:false,tag_name:'v'+v,html_url:page,
  assets:[asset(file,zip),asset('YingXu-'+v+'-SHA256.txt',sums)]};
assert.ok(compare(v,'1.2.10')>0);
assert.ok(compare('1.2.9','1.2.10')<0);
assert.equal(parseRelease(release,v).upgrade,false);
assert.equal(parseRelease(release,'1.12.0').upgrade,false);
assert.equal(parseRelease(release,'1.0.0').zip.sha,hash(zip));
for(const patch of [{draft:true},{prerelease:true},{tag_name:'v1.11.12-rc.1'},
  {html_url:'https://example.org'},{assets:[]},{assets:[...release.assets,release.assets[0]]},
  ...[{size:0},{size:2**31},{digest:null},{name:'bad.zip'},{state:'draft'},{browser_download_url:'https://example.org'}]
      .map(alt=>({assets:[{...release.assets[0],...alt}]}))]){
  assert.throws(()=>parseRelease({...release,...patch},'1.0.0'));
}
for(const url of ['http://release-assets.githubusercontent.com/1','https://evil.example/1',
  'https://release-assets.githubusercontent.com.evil.example/1','https://a@objects.githubusercontent.com/x',
  'https://objects.githubusercontent.com:1234/x','file:///C:/thing'])assert.equal(allowedRedirect(url),false);
assert.equal(allowedRedirect('https://release-assets.githubusercontent.com/path?token=x'),true);

async function test(){
  const workspace=await fs.mkdtemp(path.join(os.tmpdir(),'yingxu-update-test-'));
  try{
    const current='1.2.1';
    let bad='',gets=0,commits=0,cancelled=0,quits=0,idle=0,block=0;
    const seen=[],messages=[],links=[];
    const fetcher=async(url,opt)=>{
      seen.push(url);
      assert.equal(opt.redirect,'manual');assert.equal(opt.credentials,'omit');
      if(url===feed){
        if(bad==='offline')throw Error('offline');
        if(bad==='limit')return new Response('slow',{status:429});
        return Response.json(release);
      }
      if(url===release.assets[1].browser_download_url)return new Response(bad==='sum'?Buffer.alloc(sums.length):sums);
      if(url===release.assets[0].browser_download_url){
        gets++;
        if(bad==='redirect')return new Response('',{status:302,headers:{location:'https://example.org/bad.zip'}});
        return new Response(null,{status:302,headers:{location:'https://release-assets.githubusercontent.com/path'}});
      }
      assert.equal(url,'https://release-assets.githubusercontent.com/path');
      if(bad==='slow')return new Promise((resolve,reject)=>opt.signal.addEventListener('abort',()=>reject(Error('stopped'))));
      const bytes=bad==='size'?Buffer.concat([zip,zip]):bad==='hash'?Buffer.alloc(zip.length):zip;
      return new Response(bytes);
    };
    const options={profile:workspace,current,root:path.join(workspace,'program'),packaged:true,
      send:s=>messages.push(s),fetcher,open:url=>links.push(url),background:false,
      idle:async()=>++idle!==block,quit:()=>{quits++},
      installer:async()=>({commit:async()=>{commits++;},cancel:()=>{cancelled++;}})};
    let app=new SoftwareUpdates(options);
    await app.action('auto',false);await app.action('downloadAutomatically',true);
    assert.equal(app.state().download,true);
    app.close();app=new SoftwareUpdates(options);
    assert.equal(app.state().auto,false);assert.equal(app.state().download,true);
    for(const condition of ['offline','limit']){
      bad=condition;const s=await app.action('check');
      assert.equal(s.phase,'error');assert.equal(s.issue,bad==='offline'?'network':'limit');
    }
    bad='';
    assert.equal((await app.action('check')).phase,'available');
    await app.action('notes');assert.deepEqual(links,[page]);
    assert.equal((await app.action('skip')).phase,'skipped');
    assert.equal((await app.check(false)).phase,'skipped');
    assert.equal((await app.action('check')).phase,'available');
    for(const condition of ['redirect','sum','size','hash']){
      bad=condition;
      const s=await app.action('download');
      assert.equal(s.phase,'downloadError',condition);
      assert.equal(s.issue,condition==='redirect'?'metadata':'integrity',condition);
      await app.action('install');assert.equal(commits,0);
      assert.ok(!(await fs.readdir(app.dir)).some(x=>x.endsWith('.part')||x.endsWith('.zip')));
    }
    bad='slow';
    const before=seen.length;
    const pending=app.action('download');
    for(let n=0;n<100&&seen.length<before+3;n++)await new Promise(r=>setTimeout(r,5));
    await app.action('cancel');assert.equal((await pending).phase,'available');
    bad='';
    await app.action('auto',true);
    const done=await app.check(false);
    assert.equal(done.phase,'ready');assert.equal(done.bytes,zip.length);
    assert.equal(gets,5);
    assert.deepEqual(await fs.readFile(path.join(app.dir,file)),zip);
    assert.equal(quits,0);
    app.close();app=new SoftwareUpdates(options);
    assert.equal((await app.check(false)).phase,'ready');
    assert.equal(gets,5,'valid cache reused');
    block=1;assert.equal((await app.action('install')).issue,'busy');
    block=3;assert.equal((await app.action('install')).issue,'busy');
    assert.equal(cancelled,1);assert.equal(commits,0);
    block=0;assert.equal((await app.action('install')).phase,'installing');
    assert.equal(commits,1);assert.equal(quits,1);
    app.close();
    assert.ok(messages.some(s=>s.phase==='downloading'&&s.bytes));
    const receipt={from:current,target:v,status:'rollback',token:'ab'.repeat(16)};
    await fs.writeFile(path.join(app.dir,'result.json'),JSON.stringify(receipt));
    app=new SoftwareUpdates(options);
    assert.equal(app.state().lastInstall,'rollback');
    assert.equal(app.state().phase,'skipped');
    assert.equal((await app.check(false)).phase,'skipped');
    assert.equal(app.state().pending,'');
    assert.equal(gets,5);
    app.close();app=new SoftwareUpdates(options);
    assert.equal(app.state().phase,'skipped');
    assert.equal((await app.action('check')).phase,'available');
    app.report();
    assert.equal(app.state().skipped,'','the same receipt cannot undo a manual retry');
    app.close();app=new SoftwareUpdates(options);
    assert.equal(app.state().phase,'pending');
    app.close();
    console.log('PASS: trusted release routing, versions, skip, prefs, network, rate limits, digest, size, cancellation, cache, auto download and busy restart gate.');
  }finally{
    if(path.dirname(workspace)===path.resolve(os.tmpdir())&&path.basename(workspace).startsWith('yingxu-update-test-'))
      await fs.rm(workspace,{recursive:true,force:true});
  }
}
test().catch(error=>{console.error(error);process.exitCode=1;});
