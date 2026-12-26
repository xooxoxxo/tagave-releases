#!/usr/bin/env node
// The parts of a tagave CLI release that are not building or signing.
// Public workflows use publication.mjs.
//
//   release.mjs preflight <tag>             check tag and existing releases before assembly
//   release.mjs version                     version and tag, for $GITHUB_OUTPUT
//   release.mjs assemble <archives> <out>   installer, formula and checksums for four archives
//   release.mjs check <folder> <tag>        is the folder a complete release
//   release.mjs publication <folder> <tag> <source>   exact JSON signing input
// Plain Node (22+, global fetch), no npm dependencies.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, renameSync, mkdtempSync, rmSync, copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { archives, inspect, targets } from './archive.mjs';
import { currentPurpose, downloads, installer, publicFiles, verifyRecord } from './distribution.mjs';

const CLI = fileURLToPath(new URL('../../cli/', import.meta.url));
const TAP = 'xooxoxxo/homebrew-tap';
/** In the body of every draft that this script made. */
export const MARK = '<!-- made by cli-release.yml -->';

export const FILES = publicFiles.slice(0,-1);

export class ReleaseError extends Error {}
const must = (ok, message) => {
  if (!ok) throw new ReleaseError(message);
};

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const sumOf = (folder, name) => sha256(readFileSync(join(folder, name)));

export function versionOf(tag) {
  const version = /^cli-v(\d+\.\d+\.\d+)$/.exec(tag ?? '')?.[1];
  must(version, 'expected a stable CLI tag');
  return version;
}

/** The branches that releases are built from. sign-macos.sh has the same rule. */
export const isReleaseRef = ref => ref === 'refs/heads/main';

/** Building a candidate never selects the version served by the site. */
export function workspaceVersion(cargo) {
  const section = cargo.split(/^\[workspace\.package\]$/m)[1]?.split(/^\[/m)[0] ?? '';
  const version = /^version = "([^"]+)"$/m.exec(section)?.[1];
  const tag = `cli-v${version}`;
  versionOf(tag);
  return { version, tag };
}

// Generate both install routes from the same four final archives.
function inventory(folder, tag, commit) {
  versionOf(tag);
  must(/^[0-9a-f]{40}$/.test(commit ?? ''), 'invalid release commit');
  return {tag, commit, builds: targets.map((target,i) => inspect(join(folder, FILES[i]), target))};
}

function formula({tag, builds}) {
  const block = ({target, archive, archive_sha256}) => [
    '    on_'+(target.startsWith('aarch64') ? 'arm' : 'intel')+' do',
    '      url "'+downloads(tag)+'/'+archive+'"',
    '      sha256 "'+archive_sha256+'"',
    '    end',
  ].join('\n');
  const urls = os => builds.filter(b => b.target.endsWith(os)).map(block).join('\n');
  return `class Tagave < Formula
  desc "Play music from your tagave server in a terminal"
  homepage "https://tagave.app"
  version "${versionOf(tag)}"
  license "AGPL-3.0-only"

  on_macos do
    depends_on macos: :sonoma
${urls('darwin')}
  end

  on_linux do
    depends_on "patchelf" => :build
    depends_on "alsa-lib"
${urls('gnu')}
  end

  def install
    odie "tagave needs macOS 14.2 or later" if OS.mac? && MacOS.full_version < "14.2"
    bin.install "tagave"
    # Prefer system ALSA so PipeWire and PulseAudio can see the host plugins.
    if OS.linux? && !quiet_system(bin/"tagave", "--version")
      system "patchelf", "--set-rpath", Formula["alsa-lib"].opt_lib.to_s, bin/"tagave"
    end
    system bin/"tagave", "--version"
  end

  test do
    assert_equal "tagave #{version}", shell_output("#{bin}/tagave --version").strip
  end
end
`;
}

function generated(release) {
  return {
    'release.json': JSON.stringify(release, null, 2)+'\n',
    'tagave.rb': formula(release),
    'tagave-installer.sh': installer(release.tag, release.builds),
  };
}
const sums = folder => FILES.slice(0,-1).map(name=>sumOf(folder,name)+'  '+name+'\n').join('');

export function assemble(source, out, commit) {
  const {tag} = workspaceVersion(readFileSync(join(CLI,'Cargo.toml'),'utf8'));
  must(readdirSync(source).length===archives.length,'expected exactly four archives');
  mkdirSync(out);
  for (const name of archives) {
    must(lstatSync(join(source,name)).isFile(),'invalid input '+name);
    copyFileSync(join(source,name),join(out,name));
  }
  const release = inventory(out,tag,commit);
  for (const [name,text] of Object.entries(generated(release))) writeFileSync(join(out,name),text);
  writeFileSync(join(out,'sha256.sum'),sums(out));
  check(out,tag);
  return tag;
}

export function check(folder, tag) {
  const found = readdirSync(folder);
  must(found.length===FILES.length && FILES.every(name=>found.includes(name) &&
    lstatSync(join(folder,name)).isFile()),'unexpected release inventory');
  const read = name => readFileSync(join(folder,name),'utf8');
  must(read('sha256.sum')===sums(folder),'invalid checksums');
  const release = inventory(folder,tag,JSON.parse(read('release.json')).commit);
  for (const [name,text] of Object.entries(generated(release))) must(read(name)===text,'invalid '+name);
  return release;
}

// SOURCE-PATHS.txt includes every reviewed file, including the vendor tree.
export function checkSourcePaths(paths) {
  must(sha256(paths.sort().join('\n')+'\n')==='94efa841de28958599719586c42606352deeda1f5e669bf8f4c92883617179e5',
    'review the source path inventory before release');
}

// Validate the build identity and indispensable inputs before presenting a
// digest for approval. Source review and a clean rebuild remain separate gates.
function checkSource(source,tag,commit) {
  must(lstatSync(source).isFile(), 'invalid source offer');
  const tar = (...args) => execFileSync('/usr/bin/tar',args,{
    env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},encoding:'utf8',maxBuffer:32<<20,stdio:['ignore','pipe','pipe'],
  });
  let files,build;
  try {
    const entries = tar('-tzf',source).trimEnd().split('\n');
    checkSourcePaths(entries.filter(path=>!path.endsWith('/')));
    files = new Set(entries);
    build = tar('-xOzf',source,'tagave/BUILD.txt').trimEnd().split('\n');
  } catch {
    throw new ReleaseError('invalid source archive');
  }
  must(build.shift()===tag && build.shift()===commit, 'source identity mismatch');
  for(const name of [...build,'.github/workflows/cli-release.yml','.github/workflows/cli-publish.yml','LICENSE','cli/Cargo.lock','cli/.cargo/config.toml','cli/crates/tagave/Cargo.toml',
    'cli/crates/engine/Cargo.toml','scripts/cli/SOURCE.md']) {
    must(files.has('tagave/'+name),'missing source input '+name);
  }
  must([...files].some(name=>name.startsWith('tagave/cli/vendor/') && name.endsWith('/Cargo.toml')),
    'source archive has no vendored dependencies');
}

// Produce the exact signing input for the owner. Never copy a checkout or
// accept a caller-selected list of additional public files.
export function publicationPayload(folder, tag, source) {
  const {commit} = check(folder,tag);
  checkSource(source,tag,commit);
  const files = publicFiles.map(name => {
    const path = name==='tagave-source.tar.gz' ? source : join(folder,name);
    const stat=lstatSync(path);
    must(stat.isFile() && stat.size>0, 'invalid file '+name);
    return {name,bytes:stat.size,sha256:sha256(readFileSync(path))};
  });
  return {purpose:currentPurpose,tag,commit,url:downloads(tag),files};
}

// Stage under a private parent. A host adapter must expose only the finished
// directory as one immutable version, never the temporary upload prefix.
export function stagePublication(folder,source,parent,record,trust) {
  const {tag,files}=verifyRecord(record,trust);
  const destination=join(parent,tag);
  must(!existsSync(destination), tag+' is already staged');
  const tmp=mkdtempSync(join(parent,'.staging-'));
  try {
    const candidate=join(tmp,'candidate');
    mkdirSync(candidate);
    for(const {name} of files) {
      const isSource=name==='tagave-source.tar.gz';
      const from=isSource ? source : join(folder,name);
      must(lstatSync(from).isFile(), 'invalid input '+name);
      copyFileSync(from,join(isSource ? tmp : candidate,name));
    }
    const proposed=publicationPayload(candidate,tag,join(tmp,'tagave-source.tar.gz'));
    must(JSON.stringify(proposed)===JSON.stringify(record.payload),'publication mismatch');
    renameSync(join(tmp,'tagave-source.tar.gz'),join(candidate,'tagave-source.tar.gz'));
    writeFileSync(join(candidate,'publication.json'),JSON.stringify(record),{flag:'wx'});
    renameSync(candidate,destination);
  } finally { rmSync(tmp,{recursive:true,force:true}); }
  return destination;
}

/** gh without the tap token. */
function runGh(args) {
  const { PATH, HOME, GITHUB_TOKEN } = process.env;
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'], env: { PATH, HOME, GH_TOKEN: GITHUB_TOKEN } });
}

// Public publication requires the exact hosted main workflow for every file.
export function verifyAttestations(repo, folder, commit, run = runGh, names = FILES) {
  for (const name of names) {
    let found;
    try {
      found = JSON.parse(run(['attestation', 'verify', join(folder, name),
        '--repo', repo, '--signer-workflow', `${repo}/.github/workflows/cli-release.yml`,
        '--source-digest', commit, '--signer-digest', commit, '--deny-self-hosted-runners', '--source-ref','refs/heads/main', '--format', 'json']));
    } catch (error) {
      throw new ReleaseError(`${name} has no valid attestation from cli-release.yml at ${commit}\n${error.stderr || error.message}`);
    }
    must(found.some((a) => isReleaseRef(a.verificationResult?.signature?.certificate?.sourceRepositoryRef)),
      name+' was not built from main');
  }
}

// -- GitHub ------------------------------------------------------------------

/** A small GitHub client. `get` answers null for 404. */
export function github(token, { fetch = globalThis.fetch, api = 'https://api.github.com' } = {}) {
  must(token, 'no token');
  async function call(method, path, { body, raw, type = 'application/json', accept = 'application/vnd.github+json' } = {}) {
    const url = path.startsWith('https://') ? path : `${api}${path}`;
    const res = await fetch(url, {
      method, redirect: 'error',
      headers: { Accept: accept, Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'tagave-ci', ...(body || raw ? { 'Content-Type': type } : {}) },
      body: raw ?? (body ? JSON.stringify(body) : undefined),
    });
    if (method === 'GET' && res.status === 404) return null;
    if (!res.ok) {
      const error = new ReleaseError(`${method} ${new URL(url).pathname}: ${res.status}`);
      error.status = res.status;
      throw error;
    }
    if (accept === 'application/octet-stream') return Buffer.from(await res.arrayBuffer());
    return res.status === 204 ? null : res.json();
  }
  return {
    get: (path, options) => call('GET', path, options),
    post: (path, options) => call('POST', path, options),
    patch: (path, options) => call('PATCH', path, options),
    put: (path, options) => call('PUT', path, options),
    delete: (path) => call('DELETE', path),
  };
}

/** Every release with this tag name, drafts included. */
async function releasesOf(gh, repo, tag) {
  const found = [];
  for (let page = 1; ; page++) {
    const list = await gh.get(`/repos/${repo}/releases?per_page=100&page=${page}`);
    must(Array.isArray(list), `cannot list the releases of ${repo}`);
    found.push(...list.filter((r) => r.tag_name === tag));
    if (list.length < 100) return found;
  }
}

/** The commit a tag points at, or null when there is no such tag. */
async function commitOfTag(gh, repo, tag) {
  let object = (await gh.get(`/repos/${repo}/git/ref/tags/${tag}`))?.object;
  while (object?.type === 'tag') object = (await gh.get(`/repos/${repo}/git/tags/${object.sha}`))?.object;
  return object?.sha ?? null;
}

export function releaseBody({ tag, commit }) {
  const instructions = 'After promotion, run `curl -fsSL https://tagave.app/player.sh | sh` to install or update. With Homebrew use `brew install xooxoxxo/tap/tagave` or `brew update && brew upgrade xooxoxxo/tap/tagave`. After updating run `tagave quit` and reopen the player.';
  return `${MARK}
The tagave command line player. macOS 14.2 or later; Linux with glibc 2.35 or later and \`libasound.so.2\`.

${instructions}

[Matching source and build instructions](${downloads(tag)}/tagave-source.tar.gz)

Built from ${commit}. Verify publication.json before using a downloaded installer directly.
`;
}

export async function preflight(gh,repo,tag) {
  versionOf(tag);
  const existing = await releasesOf(gh, repo, tag);
  must(existing.every((r) => r.draft), `${tag} is already published: raise the version in cli/Cargo.toml`);
  must(existing.every((r) => r.body?.includes(MARK)), `there is a draft for ${tag} that this workflow did not make`);
  must(!(await commitOfTag(gh, repo, tag)), `the tag ${tag} already exists`);

  return existing;
}

async function tapFormula(gh,product,version,ref) {
  const path = `/repos/${TAP}/contents/Formula/${product}.rb`;
  const current = await gh.get(ref ? path+"?ref="+ref : path);
  if (!current) return {path};
  const text = Buffer.from(current.content,'base64').toString('utf8');
  const there = /^ {2}version "(\d+\.\d+\.\d+)"$/m.exec(text)?.[1];
  must(there, `${product} in the tap has no version`);
  must(version.localeCompare(there, 'en', { numeric: true }) >= 0, `the tap has ${there}, newer than ${version}`);
  return {path,current,text,there};
}

export async function commitTap(gh,folder,tag,gate) {
  const version = versionOf(tag);
  // Compare at the exact parent and fast-forward once. A race fails closed.
  const git = `/repos/${TAP}/git`;
  const parent = (await gh.get(git+'/ref/heads/main')).object.sha;
  must(/^[0-9a-f]{40}$/.test(parent), 'invalid tap head');
  const formula = readFileSync(join(folder,'tagave.rb'),'utf8');
  const {text,there}=await tapFormula(gh,'tagave',version,parent);
  if (text === formula) return 'already current';
  must(there !== version, 'another formula exists for '+version);
  const tree=[{path:'Formula/tagave.rb',mode:'100644',type:'blob',content:formula}];
  await gate(folder,tag);
  try {
    const base = await gh.get(git+'/commits/'+parent);
    const snapshot = await gh.post(git+'/trees',{body:{base_tree:base.tree.sha,tree}});
    const commit = await gh.post(git+'/commits',{body:{
      message:'tagave '+version, parents:[parent], tree:snapshot.sha,
    }});
    await gh.patch(git+'/refs/heads/main',{body:{sha:commit.sha,force:false}});
  } catch (error) {
    throw new ReleaseError(`${error.message}
${tag} is published, but the tap does not have it yet. HOMEBREW_TAP_TOKEN needs "Contents: write" on ${TAP}.
Re-run only the failed tap job in this run after checking the cause. Do not start a new publication.`);
  }
  return `the tap has ${version}`;
}

// -- command line ------------------------------------------------------------

async function main([command, ...args]) {
  const { env } = process;
  const repo = env.GITHUB_REPOSITORY;
  const usage = (n) => must(args.length === n && args.every(Boolean), 'wrong arguments, see the top of release.mjs');
  switch (command) {
    case 'version': {
      usage(0);
      must(!env.GITHUB_REF || isReleaseRef(env.GITHUB_REF), `releases are built from main, not from ${env.GITHUB_REF}`);
      const { version, tag } = workspaceVersion(readFileSync(join(CLI, 'Cargo.toml'), 'utf8'));
      return `version=${version}\ntag=${tag}`;
    }
    case 'preflight':
      usage(1);
      await preflight(github(env.GITHUB_TOKEN), repo, args[0]);
      return `${args[0]} is available`;
    case 'files':
      usage(0);
      return FILES.join('\n');
    case 'assemble':
      usage(2);
      return assemble(args[0],args[1],env.GITHUB_SHA);
    case 'check':
      usage(2);
      return `${args[1]} is complete, built from ${check(args[0], args[1]).commit}`;
    case 'publication':
      usage(3);
      process.stdout.write(JSON.stringify(publicationPayload(...args)));
      return;
    default:
      throw new ReleaseError('unknown command, see the top of release.mjs');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const said = await main(process.argv.slice(2));
    if (said) console.log(said);
  } catch (error) {
    console.error(error instanceof ReleaseError ? `release: ${error.message}` : error);
    process.exit(1);
  }
}
