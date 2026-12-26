import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { targets } from './archive.mjs';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const requireValid = (ok, reason) => { if (!ok) throw new Error(reason); };
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const digest = data => createHash('sha256').update(data).digest('hex');
// Keep accepted formats append-only. A new inventory or host gets its own
// signed purpose. Existing site decisions still use the original exact list.
const v1 = Object.freeze({
  root: 'https://github.com/xooxoxxo/tagave-releases/releases/download',
  files: Object.freeze([
    'tagave-aarch64-apple-darwin.tar.xz', 'tagave-aarch64-unknown-linux-gnu.tar.xz',
    'tagave-x86_64-apple-darwin.tar.xz', 'tagave-x86_64-unknown-linux-gnu.tar.xz',
    'release.json', 'tagave-installer.sh', 'tagave.rb', 'sha256.sum', 'tagave-source.tar.gz',
  ]),
});
const formats = new Map([
  ['tagave-cli-publish-v1', v1],
]);
export const currentPurpose = 'tagave-cli-publish-v1';
export const publicFiles = formats.get(currentPurpose).files;

export function downloads(tag, purpose=currentPurpose) {
  const root = formats.get(purpose)?.root;
  requireValid(/^https:\/\/[a-z0-9.-]+(\/[A-Za-z0-9_-]+)+$/.test(root), 'invalid download root');
  requireValid(/^cli-v\d+\.\d+\.\d+(-[a-zA-Z0-9]+(\.[a-zA-Z0-9]+)*)?$/.test(tag), 'invalid version');
  return root + '/' + tag;
}

function pin(bytes, hash) {
  requireValid(Number.isSafeInteger(bytes) && bytes > 0 && sha(hash), 'invalid download pin');
  return bytes + ' ' + hash;
}

export function launcher(tag, {bytes, sha256}, purpose=currentPurpose) {
  return read('download.sh') + `
launch() {
    stage "\${TMPDIR:-/tmp}"
    download "$dir/installer" "${downloads(tag,purpose)}/tagave-installer.sh" ${pin(bytes,sha256)}
    sh "$dir/installer" "$@"
}
launch "$@"
`;
}

export function installer(tag, builds) {
  const cases = targets.map((target, i) => {
    const build = builds[i];
    requireValid(build.target === target, 'incorrect target');
    return '        '+target+') set -- '+pin(build.archive_bytes,build.archive_sha256)+' '+
      pin(build.executable_bytes,build.executable_sha256)+' ;;';
  });
  return read('download.sh') + '\nbase_url="'+downloads(tag)+'"\n' +
    read('installer-end.sh').replace('        # RELEASE_PINS', cases.join('\n'));
}

// The trusted key and revocations are local policy, never supplied by a mirror.
function signed({payload,signature},publicKey) {
  requireValid(publicKey?.asymmetricKeyType === 'ed25519' &&
    verify(null,Buffer.from(JSON.stringify(payload)),publicKey,Buffer.from(signature,'base64')), 'invalid publication signature');
  return payload;
}

export function verifyRecord(record, {publicKey,revoked}) {
  const payload = signed(record,publicKey);
  const {purpose,tag,commit,url,files} = payload;
  const expected = formats.get(purpose)?.files;
  requireValid(expected && url === downloads(tag,purpose) &&
    /^[a-f0-9]{40}$/.test(commit), 'wrong publication scope');
  requireValid(Array.isArray(revoked) && !revoked.includes(tag), 'revoked release');
  requireValid(files.length === expected.length && expected.every((name,i)=>files[i]?.name===name),
    'incomplete publication');
  for (const file of files) pin(file.bytes,file.sha256);
  return payload;
}

async function probe(url, file, request) {
  const signal = AbortSignal.timeout(180000);
  for (let hop=0; hop<=3; hop++) {
    const parsed = new URL(url);
    requireValid(parsed.protocol==='https:' && !parsed.username && !parsed.password, 'unsafe download URL');
    const res = await request(url, {redirect:'manual',credentials:'omit',signal});
    if (res.status!==200) {
      await res.body?.cancel();
      const location = res.headers.get('location');
      requireValid([301,302,303,307,308].includes(res.status) && location && hop<3, file.name+' unavailable');
      url = new URL(location,url).href;
      continue;
    }
    const hash=createHash('sha256');
    let bytes=0;
    for await (const chunk of res.body) {
      bytes+=chunk.byteLength;
      requireValid(bytes<=file.bytes, file.name+' exceeds expected size');
      hash.update(chunk);
    }
    requireValid(bytes===file.bytes && hash.digest('hex')===file.sha256,file.name+' mismatch');
    return;
  }
  throw new Error('redirect limit');
}

export async function verifyPublic(record,trust,request=fetch) {
  const info=verifyRecord(record,trust);
  const data=Buffer.from(JSON.stringify(record));
  const evidence={name:'publication.json',bytes:data.length,sha256:digest(data)};
  for (const file of [evidence,...info.files]) await probe(info.url+'/'+file.name,file,request);
  return info;
}

function approvedLauncher({tag,files,purpose}) {
  requireValid(/^cli-v\d+\.\d+\.\d+$/.test(tag),'stable releases only');
  return launcher(tag,files.find(file=>file.name==='tagave-installer.sh'),purpose);
}

export function selectionPayload(record,sequence,action,script=approvedLauncher(record.payload)) {
  requireValid(typeof script==='string' && script.length>0 && /^cli-v\d+\.\d+\.\d+$/.test(record.payload.tag),'invalid launcher');
  requireValid(Number.isSafeInteger(sequence) && sequence>0, 'invalid sequence');
  requireValid(['promote','rollback'].includes(action),'invalid action');
  return {purpose:'tagave-cli-'+action+'-v1',sequence,
    publication:digest(JSON.stringify(record)),launcher:digest(script)};
}

// The isolated publisher keeps the accepted sequence outside the candidate.
// Redeployments must reproduce that exact signed decision.
export function authorize(policy) {
  const info=verifyRecord(policy.record,policy);
  const selected=signed(policy.selection,policy.publicKey);
  requireValid(selected.sequence===policy.sequence,'wrong selection sequence');
  const action=selected.purpose==='tagave-cli-rollback-v1'?'rollback':'promote';
  const script=policy.launcher ?? approvedLauncher(info);
  const expected=selectionPayload(policy.record,policy.sequence,action,script);
  requireValid(JSON.stringify(selected)===JSON.stringify(expected),'invalid selection');
  return script;
}

export function channel() {
  const policy=JSON.parse(read('channel.json'));
  if (!policy.record && policy.sequence===0) return null;
  return {...policy,publicKey:createPublicKey(policy.publicKey)};
}

export async function gateTap(folder,tag,policy=channel(),request) {
  requireValid(policy && !policy.disabled,'No signed promotion');
  authorize(policy);
  const {files,tag:approved}=await verifyPublic(policy.record,policy,request);
  requireValid(approved===tag,'tap version mismatch');
  for (const {name,sha256,bytes} of files) {
    if (name==='tagave-source.tar.gz') continue; // public source was probed above
    const file=readFileSync(join(folder,name));
    requireValid(file.length===bytes && digest(file)===sha256,name+' mismatch');
  }
}

// The publisher must persist this result with a compare-and-swap against the
// prior protected state. Site builds consume that state without advancing it.
export function nextChannel(previous,record,selection,launcher) {
  const {tag}=verifyRecord(record,previous);
  const next={...previous,sequence:previous.sequence+1,record,selection,launcher};
  next.launcher=authorize(next);
  const fingerprint=digest(JSON.stringify(record));
  const history=previous.history ?? {};
  requireValid(!history[tag] || history[tag]===fingerprint,'immutable version conflict');
  const current=previous.record?.payload.tag;
  const older=current && tag.localeCompare(current,'en',{numeric:true})<0;
  if (older) requireValid(history[tag] && selection.payload.purpose==='tagave-cli-rollback-v1',
    'rollback requires a prior approved version');
  else requireValid(selection.payload.purpose==='tagave-cli-promote-v1','unexpected rollback');
  return {...next,history:{...history,[tag]:fingerprint}};
}
