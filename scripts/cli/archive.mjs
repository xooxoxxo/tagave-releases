// Release inventories come from the final tarballs. No executable is run.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, lstatSync } from 'node:fs';
import { basename } from 'node:path';

export const targets = ['aarch64-apple-darwin', 'aarch64-unknown-linux-gnu', 'x86_64-apple-darwin', 'x86_64-unknown-linux-gnu'];
export const archives = targets.map(t => 'tagave-'+t+'.tar.xz');
const sha256 = data => createHash('sha256').update(data).digest('hex');
const checked = new Map();

export function inspect(archive, target) {
  const name = 'tagave-'+target;
  const fail = why => { throw new Error(name+' archive: '+why); };
  if (!targets.includes(target) || basename(archive)!==name+'.tar.xz' ||
      !lstatSync(archive).isFile() || lstatSync(archive).size > 128<<20) fail('wrong identity');
  const data = readFileSync(archive);
  const digest = sha256(data);
  const cache = name + digest;
  if (checked.has(cache)) return structuredClone(checked.get(cache));
  const tar = flags => execFileSync('/usr/bin/tar',[flags,'-'],{input:data, maxBuffer:160<<20,env:{PATH:'/usr/bin:/bin',LC_ALL:'C',COPYFILE_DISABLE:'1'}});
  const expected = new Set(['tagave','LICENSE','README.md','licenses/AWS-LC.txt','licenses/CRATES.txt','licenses/RUST-LIBRARY.html'].map(file=>name+'/'+file));
  const paths=tar('-tJf').toString().trimEnd().split('\n');
  const members = {};
  const seen = new Set();
  for (const row of tar('-tvJf').toString().trimEnd().split('\n')) {
    const cols = row.trim().split(/\s+/);
    const file = cols.at(-1);
    if (file!==paths.shift()) fail('unexpected path');
    if (file===name+'/tagave' && row[3]!=='x') fail('not executable');
    if (seen.has(file)) fail('duplicate member '+file);
    seen.add(file);
    if (row.startsWith('d') && [name,name+'/licenses'].includes(file.replace(/\/$/, ''))) continue;
    const size = Number(cols[cols[1].includes('/') ? 2 : 4]);
    if (!row.startsWith('-') || / link to | -> /.test(row) || !expected.delete(file) || !Number.isSafeInteger(size) || size<=0) fail('unexpected member '+file);
    members[file]=size;
  }
  if (paths.length || expected.size) fail('missing member '+[...expected].join(', '));
  const files = tar('-xOJf');
  let offset=0, program;
  for (const [file,size] of Object.entries(members)) {
    if (file===name+'/tagave') program=files.subarray(offset,offset+size);
    offset+=size;
  }
  if (offset!==files.length || !program) fail('incorrect member sizes');
  const result = {target,
    archive:basename(archive),archive_bytes:data.length,archive_sha256:digest,
    executable_bytes:program.length,executable_sha256:sha256(program),members};
  checked.set(cache,structuredClone(result));
  return result;
}
