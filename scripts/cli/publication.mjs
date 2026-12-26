// Stage 1. This file runs only in the public snapshot workflows.
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authorize, verifyRecord, digest, downloads, publicFiles, selectionPayload, verifyPublic } from './distribution.mjs';
import { github, publicationPayload, releaseBody, stagePublication, commitTap, verifyAttestations, workspaceVersion } from './release.mjs';

export const repo='xooxoxxo/tagave-releases';
const api='/repos/'+repo;
const assetNames=[...publicFiles,'publication.json'];
const ensure=(ok,message)=>{if(!ok) throw Error(message);};
const read=name=>readFileSync(name,'utf8');
const hash=value=>digest(JSON.stringify(value));

export function signed(payload,key) {
  ensure(key.asymmetricKeyType==='ed25519','Ed25519 required');
  return {payload,signature:sign(null,Buffer.from(JSON.stringify(payload)),key).toString('base64')};
}

function matchAssets(release,folder) {
  ensure(release.assets?.length===assetNames.length,'unexpected release inventory');
  for(const name of assetNames) {
    const asset=release.assets.find(item=>item.name===name);
    const data=readFileSync(join(folder,name));
    ensure(asset?.state==='uploaded' && asset.size===data.length &&
      asset.digest==='sha256:'+digest(data),'missing or different release file '+name);
  }
}

async function requireCurrent(gh,commit) {
  ensure((await gh.get(api+'/git/ref/heads/main'))?.object?.sha===commit,'main changed');
}

// No edits to an existing public version. Resume only a matching draft.
// Upload destination is fixed, never taken from a response carrying a URL.
export async function publishOnce(gh,admin,folder,info) {
  const {tag,commit}=info;
  ensure((await admin.get(api+'/immutable-releases'))?.enabled===true,'immutable releases required');
  const releases=[];
  for(let page=1;;page++){
    const batch=await gh.get(api+'/releases?per_page=100&page='+page);
    ensure(Array.isArray(batch),'cannot list releases');
    releases.push(...batch.filter(item=>item.tag_name===tag));
    if(batch.length<100) break;
  }
  ensure(releases.length<=1,'multiple matching releases');
  let [release]=releases;
  const ref=api+'/git/ref/tags/'+tag;
  const tagged=await gh.get(ref);
  const body=releaseBody(info);
  if (!release || release.draft) {
    await requireCurrent(gh,commit);
    ensure(!tagged,'unexpected existing tag');
    if (!release) release=await gh.post(api+'/releases',{body:{
      tag_name:tag,target_commitish:commit,name:'tagave '+tag,draft:true,prerelease:false,body,
    }});
    ensure(release.draft && release.target_commitish===commit && release.body===body,'foreign draft');
    for(const name of assetNames) {
      const raw=readFileSync(join(folder,name));
      const prior=release.assets.find(asset=>asset.name===name);
      if(prior) {
        ensure(prior.state==='uploaded' && prior.digest==='sha256:'+digest(raw),'draft conflict '+name);
        continue;
      }
      await gh.post('https://uploads.github.com'+api+'/releases/'+release.id+'/assets?name='+name,
        {raw,type:'application/octet-stream'});
    }
    const path=api+'/releases/'+release.id;
    const final=await gh.get(path);
    ensure(final.draft && final.tag_name===tag && final.body===body && final.target_commitish===commit,'draft changed');
    matchAssets(final,folder);
    ensure((await admin.get(api+'/immutable-releases'))?.enabled===true,'immutability changed');
    ensure((await gh.get(api+'/git/ref/heads/main'))?.object?.sha===commit && !(await gh.get(ref)),'ref changed');
    await gh.patch(path,{body:{draft:false,prerelease:false,target_commitish:commit,tag_name:tag}});
    release=await gh.get(path);
  }
  ensure(!release.draft && release.immutable===true && release.tag_name===tag,'release not immutable');
  matchAssets(release,folder);
  const target=(await gh.get(ref))?.object;
  ensure(target?.type==='commit' && target.sha===commit,'wrong published commit');
}

function dispatch(env) {
  ensure(env.GITHUB_REPOSITORY===repo && env.GITHUB_REF==='refs/heads/main' &&
    env.GITHUB_EVENT_NAME==='workflow_dispatch','only public main dispatches');
}

function candidate(mode,env) {
  const {tag,version}=workspaceVersion(read('cli/Cargo.toml'));
  ensure(/^\d+\.\d+\.\d+$/.test(version),'stable releases only');
  const folder='candidate/build', source='candidate/tagave-source.tar.gz';
  const commit=env.GITHUB_SHA;
  if(mode!=='summary') {
    ensure(/^[a-f0-9]{64}$/.test(env.EXPECTED),'missing approved digest');
    verifyAttestations(repo,folder,commit);
    verifyAttestations(repo,'candidate',commit,undefined,['tagave-source.tar.gz']);
  }
  const payload=publicationPayload(folder,tag,source);
  ensure(payload.commit===commit,'candidate commit mismatch');
  if(mode!=='summary') ensure(hash(payload)===env.EXPECTED,'wrong approved inventory');
  return {payload,folder,source,tag};
}

// An immutable publication survives a later main commit and artifact expiry.
// Read revocations from current main even when retrying an older run.
export async function liveRelease(gh,record,trust,expected) {
  const {tag,commit,files}=verifyRecord(record,trust);
  ensure(hash(record.payload)===expected,'different approval');
  const release=await gh.get(api+'/releases/tags/'+tag);
  ensure(release?.immutable===true && !release.draft && !release.prerelease &&
    release.tag_name===tag,'expected immutable public release');
  const target=(await gh.get(api+'/git/ref/tags/'+tag))?.object;
  ensure(target?.type==='commit' && target.sha===commit,'wrong published commit');
  const bytes=Buffer.from(JSON.stringify(record));
  ensure(release.assets.length===files.length+1,'unexpected release inventory');
  for(const file of [...files,{name:'publication.json',bytes:bytes.length,sha256:digest(bytes)}]) {
    const asset=release.assets.find(item=>item.name===file.name);
    ensure(asset?.state==='uploaded' && asset.size===file.bytes && asset.digest==='sha256:'+file.sha256,
      'release asset mismatch '+file.name);
  }
  const policy=await gh.get(api+'/contents/scripts/cli/revoked.json?ref=main');
  ensure(policy?.encoding==='base64','missing current revocations');
  const revoked=JSON.parse(Buffer.from(policy.content,'base64'));
  verifyRecord(record,{...trust,revoked});
}

async function smallFile(tag,name) {
  let url=downloads(tag)+'/'+name;
  for(let i=0;i<=3;i++) {
    const response=await fetch(url,{credentials:'omit',redirect:'manual',signal:AbortSignal.timeout(60000)});
    if(response.status===200) {
      const chunks=[];
      let length=0;
      for await(const part of response.body) {
        length+=part.length;
        ensure(length<=1024*1024,'oversized receipt or formula');
        chunks.push(part);
      }
      return Buffer.concat(chunks);
    }
    await response.body?.cancel();
    const location=response.headers.get('location');
    ensure([301,302,303,307,308].includes(response.status) && location,'public file unavailable');
    const next=new URL(location,url);
    ensure(next.protocol==='https:' && !next.username && !next.password,'unsafe redirect');
    url=next.href;
  }
  throw Error('redirect limit');
}

function summary(payload) {
  console.log(payload.tag+' from '+payload.commit+'\n\nInventory SHA-256: '+hash(payload)+'\n');
  for(const f of payload.files) console.log('    '+f.sha256+'  '+f.bytes+'  '+f.name);
}

async function main(mode,env) {
  dispatch(env);
  if(mode==='summary') return summary(candidate(mode,env).payload);
  const gh=github(env.GITHUB_TOKEN);
  const trust={publicKey:createPublicKey(env.CLI_PUBLIC_KEY),revoked:JSON.parse(read('scripts/cli/revoked.json'))};
  const live=record=>liveRelease(gh,record,trust,env.EXPECTED);
  const sequence=Number(env.SEQUENCE);
  ensure(Number.isSafeInteger(sequence) && sequence>0,'invalid sequence');
  if(mode==='tap') {
    const {record,selection,launcher}=JSON.parse(read('decision.json'));
    authorize({...trust,record,selection,launcher,sequence});
    const {tag,commit,files}=record.payload;
    await live(record);
    const tmp=mkdtempSync(join(tmpdir(),'tagave-tap-'));
    try {
      const names=['tagave.rb'];
      for(const name of names) {
        const bytes=await smallFile(tag,name);
        ensure(digest(bytes)===files.find(file=>file.name===name).sha256,'formula mismatch');
        writeFileSync(join(tmp,name),bytes,{flag:'wx'});
      }
      verifyAttestations(repo,tmp,commit,undefined,names);
      await commitTap(github(env.HOMEBREW_TAP_TOKEN),tmp,tag,async ()=>{
        await verifyPublic(record,trust);
        await live(record);
      });
    } finally {rmSync(tmp,{recursive:true,force:true});}
    return;
  }
  ensure(['preview','publish'].includes(mode),'unknown release phase');
  let record;
  if(env.RETRY_TAG) {
    ensure(/^cli-v\d+\.\d+\.\d+$/.test(env.RETRY_TAG),'invalid promotion retry');
    record=JSON.parse(await smallFile(env.RETRY_TAG,'publication.json'));
    ensure(record.payload.tag===env.RETRY_TAG,'wrong release');
    await live(record);
    if(mode==='preview') return summary(record.payload);
  } else {
    const {payload,folder,source}=candidate(mode,env);
    if(mode==='preview') return summary(payload);
    record=signed(payload,createPrivateKey(env.CLI_RECORD_KEY));
    const tmp=mkdtempSync(join(tmpdir(),'tagave-publication-'));
    try {
      const path=stagePublication(folder,source,tmp,record,trust);
      await publishOnce(gh,github(env.CLI_POLICY_READ),path,payload);
    } finally {rmSync(tmp,{recursive:true,force:true});}
  }
  await verifyPublic(record,trust);
  await live(record);
  const selection=signed(selectionPayload(record,sequence,'promote'),createPrivateKey(env.CLI_RECORD_KEY));
  const launcher=authorize({...trust,record,selection,sequence});
  writeFileSync('decision.json',JSON.stringify({record,selection,launcher})+'\n',{flag:'wx'});
}
if(process.argv[1]===fileURLToPath(import.meta.url)) await main(process.argv[2],process.env);
