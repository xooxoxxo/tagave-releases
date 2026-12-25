// Run only against the reviewed snapshot. Never export the repository root,
// deployment configuration, Git metadata or build directory.
import { execFileSync } from 'node:child_process';
import { readdirSync, constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { check, workspaceVersion, checkSourcePaths } from './release.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
export function sourceFiles() {
  const crates=execFileSync('git',['ls-files','-z','--','cli/crates'],{cwd:root,encoding:'utf8'}).split('\0').filter(Boolean);
  if (!crates.length || crates.some(name=>!/^cli\/crates\/(api|daemon|engine|proto|tagave)\/[a-zA-Z0-9_./-]+\.(rs|toml|json|md|mp3|m4a|opus|flac|wav|jpg|txt)$/.test(name)))
    throw Error('review unexpected crate files before exporting');
  return [...new Set(['.github/workflows/cli-release.yml','.github/workflows/cli-publish.yml','LICENSE','README.md',
    ...['.cargo/config.toml','Cargo.lock','Cargo.toml','README.md','about.hbs','about.toml',
        'dist-workspace.toml','rust-toolchain.toml'].map(name=>'cli/'+name),
    ...crates,
    ...['archive.mjs','check-binary.sh','distribution.mjs','download.sh',
        'publication.mjs','revoked.json','sign-macos.sh','get-tool.sh','installer-end.sh','licenses.sh','release.mjs','source.mjs','SOURCE.md',
        'crate-age-check.mjs','crate-age-allow.json'].map(name=>'scripts/cli/'+name)])].sort();
}

// SHA-256 of the sorted owner-facing SOURCE-PATHS.txt, including vendor.
// Stop before any source upload if Cargo or the selected inputs change paths.
export function checkPaths(source) {
  const paths=[];
  function walk(dir) {
    for(const entry of readdirSync(join(source,dir),{withFileTypes:true})) {
      const name=join(dir,entry.name);
      if(!/^[ -~]+$/.test(name)) throw Error('invalid source path');
      if(entry.isDirectory()) walk(name);
      else if(entry.isFile()) paths.push('tagave/'+name);
      else throw Error('invalid source entry');
    }
  }
  walk('');
  checkSourcePaths(paths);
}

export function exportSource(candidate,tag,destination,input=root) {
  const preflight=!candidate;
  const workflows=['cli-release','cli-publish'];
  for(const name of workflows) {
    const text=readFileSync(join(input,'.github/workflows/'+name+'.yml'),'utf8');
    if(!text.includes('github.ref_protected') || text.includes('if: false')) throw Error('expected public workflow');
  }
  const {commit}=preflight ? {commit:"preflight"} : check(candidate,tag);
  const version=workspaceVersion(readFileSync(join(root,'cli/Cargo.toml'),'utf8'));
  if (version.tag!==tag) throw Error('source version mismatch');
  const stage=mkdtempSync(join(tmpdir(),'tagave-source-'));
  try {
    const source=join(stage,'tagave');
    const files=sourceFiles();
    for (const name of files) {
      const file=join(input,name);
      if (!lstatSync(file).isFile()) throw Error('invalid source file '+name);
      mkdirSync(dirname(join(source,name)),{recursive:true});
      copyFileSync(file,join(source,name));
    }
    const cli=join(source,'cli');
    const config=execFileSync('cargo',['vendor','--locked','--offline','--versioned-dirs','vendor'],
      {cwd:cli,encoding:'utf8',maxBuffer:16<<20});
    writeFileSync(join(cli,'.cargo/config.toml'),'\n'+config,{flag:'a'});
    writeFileSync(join(source,'BUILD.txt'),[tag,commit,...files].join('\n')+'\n');
    checkPaths(source);
    if(preflight) return;
    const archive=join(stage,'source.tar.gz');
    const owner=process.platform==='darwin'
      ? ['--uid','0','--gid','0','--uname','root','--gname','root']
      : ['--owner=0','--group=0','--numeric-owner'];
    execFileSync('/usr/bin/tar',['-czf',archive,...owner,'tagave'],{cwd:stage,env:{PATH:'/usr/bin:/bin',COPYFILE_DISABLE:'1'}});
    copyFileSync(archive,destination,constants.COPYFILE_EXCL);
  } finally { rmSync(stage,{recursive:true,force:true}); }
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  const [candidate,tag,output]=process.argv.slice(2);
  if(candidate==='preflight') exportSource(null,workspaceVersion(readFileSync(join(root,'cli/Cargo.toml'),'utf8')).tag);
  else if (!output) throw Error('source.mjs <checked release directory> <tag> <new tar.gz>');
  else exportSource(resolve(candidate),tag,resolve(output));
}
