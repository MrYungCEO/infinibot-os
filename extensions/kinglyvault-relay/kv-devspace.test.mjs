// node --test extensions/kinglyvault-relay/kv-devspace.test.mjs
// KinglyVault Workspace: the fences that run on the member's InfiniBot.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

process.env.INFINIBOT_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kvr-dev-'));
process.env.KV_RELAY_SKIP_CLAUDE_MCP = '1';
const m = await import('./relay-client.mjs');
const d = await import('./kv-devspace.mjs');

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kvw-')));
const projectsRoot = path.join(base, 'InfiniBot', 'projects');
const outside = path.join(base, 'outside');
fs.mkdirSync(outside, { recursive: true });
fs.writeFileSync(path.join(outside, 'private.txt'), 'owner diary');

function space(over = {}) {
  return d.createDevspace({
    policy: d.createPolicyStore({ file: path.join(base, 'policy.json') }),
    projectsRoot,
    dataDir: path.join(base, 'data'),
    sandbox: 'basic',
    requestApproval: async () => 'denied',
    ...over,
  });
}

const s = space();
const site = s.create({ name: 'Bakery Site', template: 'website', files: [{ path: 'index.html', content: '<h1>Bakery</h1>' }, { path: 'css/styles.css', content: 'h1{color:gold}' }] }).project.path;

test('scopes + actions are registered and refused unless granted', () => {
  const token = 'test-token-0123456789abcdef0123456789';
  const e = { id: 'r1', nonce: `n-${Math.random()}`, ts: Date.now(), action: 'ws.write', scope: 'workspace.write', paramsJson: '{}' };
  const env = { ...e, sig: m.signEnvelope(e, token) };
  assert.equal(m.verifyEnvelope(env, { token, grantedScopes: ['workspace.read'] }).ok, false);
  const e2 = { ...e, nonce: `n-${Math.random()}` };
  assert.equal(m.verifyEnvelope({ ...e2, sig: m.signEnvelope(e2, token) }, { token, grantedScopes: ['workspace.write'] }).ok, true);
  // read scope cannot authorize exec
  const e3 = { ...e, nonce: `n-${Math.random()}`, action: 'ws.exec', scope: 'workspace.read' };
  assert.match(m.verifyEnvelope({ ...e3, sig: m.signEnvelope(e3, token) }, { token, grantedScopes: ['workspace.read'] }).reason, /not granted/);
});

test('projects live in ~/InfiniBot/projects/<slug>; the scaffold lands there', () => {
  assert.equal(path.dirname(site), fs.realpathSync(projectsRoot));
  assert.equal(path.basename(site), 'bakery-site');
  const list = s.list().projects.map((p) => p.path);
  assert.deepEqual(list, [site]);
  assert.equal(s.read(path.join(site, 'index.html')).content, '<h1>Bakery</h1>');
});

test('path traversal is refused', () => {
  assert.throws(() => s.read(path.join(site, '..', 'outside', 'private.txt')), /not shared|outside/);
  assert.throws(() => s.read(`${site}/../../outside/private.txt`), /not shared|outside/);
  assert.throws(() => s.write(path.join(site, '../escape.txt'), { content: 'x' }), /not shared|outside/);
  assert.throws(() => s.read('relative/index.html'), /absolute/);
  assert.throws(() => s.read(path.join(outside, 'private.txt')), /not shared/);
  assert.throws(() => s.tree('/'), /not shared/);
  assert.throws(() => s.rename(path.join(site, 'index.html'), path.join(outside, 'stolen.html')), /not shared|outside/);
  assert.ok(!fs.existsSync(path.join(base, 'escape.txt')));
});

test('symlink escapes are refused (read, write, tree, preview, project root)', () => {
  fs.symlinkSync(outside, path.join(site, 'link-out'));
  fs.symlinkSync(path.join(outside, 'private.txt'), path.join(site, 'diary.txt'));
  assert.throws(() => s.read(path.join(site, 'diary.txt')), /symlink|outside/);
  assert.throws(() => s.read(path.join(site, 'link-out', 'private.txt')), /symlink|outside/);
  assert.throws(() => s.write(path.join(site, 'link-out', 'planted.txt'), { content: 'x' }), /symlink|outside|link/);
  assert.throws(() => s.write(path.join(site, 'diary.txt'), { content: 'x' }), /symlink|outside|link/);
  assert.ok(!fs.existsSync(path.join(outside, 'planted.txt')));
  assert.equal(fs.readFileSync(path.join(outside, 'private.txt'), 'utf8'), 'owner diary');
  const names = JSON.stringify(s.tree(site));
  assert.ok(!names.includes('link-out') && !names.includes('diary.txt'), 'links out of the project are invisible');
  assert.throws(() => s.previewFetch(site, 'diary.txt'), /symlink|outside|No such/);
  // A "project" that is a symlink to elsewhere is not a project.
  fs.symlinkSync(outside, path.join(projectsRoot, 'sneaky'));
  assert.ok(!s.list().projects.some((p) => p.name === 'sneaky'));
  assert.throws(() => s.tree(path.join(projectsRoot, 'sneaky')), /not shared|symlink|outside/);
  fs.rmSync(path.join(site, 'link-out'));
  fs.rmSync(path.join(site, 'diary.txt'));
});

test('.env and key files never leave the instance (list, read, search, export, preview, write)', async () => {
  fs.writeFileSync(path.join(site, '.env'), `STRIPE_KEY=${['sk', 'live', 'abcdefghijklmnopqrstuvwx'].join('_')}\n`);
  fs.writeFileSync(path.join(site, '.env.local'), 'X=1');
  fs.writeFileSync(path.join(site, 'server.pem'), '-----BEGIN PRIVATE KEY-----\nAAA\n-----END PRIVATE KEY-----');
  fs.writeFileSync(path.join(site, 'credentials.json'), '{"a":1}');
  fs.mkdirSync(path.join(site, '.git'));
  fs.writeFileSync(path.join(site, '.git', 'config'), '[remote]');
  fs.writeFileSync(path.join(site, 'config.js'), `const apiKey = "${["AKIA", "ABCDEFGHIJKLMNOP"].join("")}"; const openai = "${["sk", "proj", "abcdefghijklmnopqrstuvwxyz123456"].join("-")}";`); // made-up keys, gitleaks:allow
  const tree = JSON.stringify(s.tree(site));
  for (const n of ['.env', '.env.local', 'server.pem', 'credentials.json', '"\\.git"', 'sk_live']) assert.ok(!new RegExp(n).test(tree), `${n} listed`);
  assert.throws(() => s.read(path.join(site, '.env')), /private/);
  assert.throws(() => s.read(path.join(site, '.env.local')), /private/);
  assert.throws(() => s.read(path.join(site, 'server.pem')), /private/);
  assert.throws(() => s.read(path.join(site, '.git', 'config')), /private/);
  assert.throws(() => s.previewFetch(site, '.env'), /private/);
  assert.throws(() => s.write(path.join(site, '.env'), { content: 'X=2' }), /private/);
  assert.throws(() => s.write(path.join(site, '.env.production'), { content: 'X=2' }), /private/);
  // Secrets inside ordinary files are redacted on the way out, and a redacted file can't be saved back over the real one.
  const cfg = s.read(path.join(site, 'config.js'));
  assert.ok(cfg.redacted);
  assert.ok(!cfg.content.includes(["AKIA", "ABCDEFGHIJKLMNOP"].join("")) && !cfg.content.includes('sk-proj-abc'));
  assert.throws(() => s.write(path.join(site, 'config.js'), { content: cfg.content }), /secrets hidden/);
  const hits = s.search(site, 'sk_live');
  assert.equal(hits.hits.length, 0);
  // Zip export: unzip and make sure none of them are inside.
  let out = await s.exportZip(site);
  let bytes = Buffer.from(out.data, 'base64');
  while (out.nextOffset) {
    out = await s.exportZip(site, { exportId: out.exportId, offset: out.nextOffset });
    bytes = Buffer.concat([bytes, Buffer.from(out.data, 'base64')]);
  }
  const { default: JSZip } = await import('jszip');
  const names = Object.keys((await JSZip.loadAsync(bytes)).files);
  assert.ok(names.some((n) => n.endsWith('index.html')));
  for (const n of names) assert.ok(!/\.env|\.pem$|credentials|\.git\//.test(n), `exported ${n}`);
  for (const n of ['.env', '.env.local', 'server.pem', 'credentials.json', 'config.js']) fs.rmSync(path.join(site, n), { force: true });
  fs.rmSync(path.join(site, '.git'), { recursive: true, force: true });
});

test('extra folders need consent on THIS machine; / and home are refused', () => {
  const pol = d.createPolicyStore({ file: path.join(base, 'policy2.json') });
  assert.throws(() => pol.allow('/'), /whole disk/);
  assert.throws(() => pol.allow(os.homedir()), /home folder/);
  assert.throws(() => pol.allow('/etc'), /system folder/);
  const mine = path.join(base, 'my-existing-site');
  fs.mkdirSync(mine);
  const sp = space({ policy: pol });
  assert.throws(() => sp.tree(mine), /not shared/);
  pol.allow(mine);
  assert.ok(sp.list().projects.some((p) => p.path === mine));
  pol.revoke(mine);
  assert.throws(() => sp.tree(mine), /not shared/);
});

test('kill switch refuses every workspace action', () => {
  const pol = d.createPolicyStore({ file: path.join(base, 'policy3.json') });
  const sp = space({ policy: pol });
  pol.setEnabled(false);
  assert.throws(() => sp.list(), /switched off/);
  assert.throws(() => sp.read(path.join(site, 'index.html')), /switched off/);
  pol.setEnabled(true);
  assert.ok(sp.list().projects.length >= 1);
});

test('exec: allow-list only, args cannot leave the project, no shell', () => {
  assert.throws(() => d.classifyExec('bash', ['-c', 'ls'], site), /can run/);
  assert.throws(() => d.classifyExec('rm', ['-rf', '/'], site), /can run/);
  assert.throws(() => d.classifyExec('node', ['../x.js'], site), /outside/);
  assert.throws(() => d.classifyExec('node', ['/etc/passwd'], site), /outside/);
  assert.throws(() => d.classifyExec('node', ['a.js;rm -rf ~'], site), /not allowed/);
  assert.throws(() => d.classifyExec('node', ['-e', 'x'], site), /script file/);
  assert.throws(() => d.classifyExec('node', ['.env'], site), /private/);
  assert.equal(d.classifyExec('npm', ['install'], site).risk, 'install');
  assert.equal(d.classifyExec('npm', ['i', 'left-pad'], site).risk, 'install');
  assert.equal(d.classifyExec('npx', ['create-vite'], site).risk, 'install');
  assert.equal(d.classifyExec('npx', ['netlify', 'deploy'], site).risk, 'deploy');
  assert.equal(d.classifyExec('npm', ['run', 'deploy'], site).risk, 'deploy');
  assert.equal(d.classifyExec('npm', ['run', 'build'], site).risk, 'safe');
  assert.equal(d.classifyExec('node', ['build.js'], site).nodeFenced, true);
});

test('exec: node scripts are confined to the project folder and the env is scrubbed', async () => {
  process.env.SUPER_SECRET_GATEWAY_TOKEN = 'gw-secret-123';
  fs.writeFileSync(
    path.join(site, 'probe.js'),
    `const fs=require('fs');
fs.writeFileSync('built.txt','ok');
try{fs.readFileSync(${JSON.stringify(path.join(outside, 'private.txt'))});console.log('READ-OUTSIDE')}catch(e){console.log('outside-blocked',e.code)}
try{fs.writeFileSync(${JSON.stringify(path.join(outside, 'w.txt'))},'x');console.log('WROTE-OUTSIDE')}catch(e){console.log('write-blocked',e.code)}
try{require('child_process').execSync('id');console.log('SPAWNED')}catch(e){console.log('spawn-blocked',e.code)}
console.log('env', process.env.SUPER_SECRET_GATEWAY_TOKEN ? 'LEAKED' : 'clean', process.cwd());`,
  );
  const r = await s.exec(site, { command: 'node', args: ['probe.js'] });
  assert.equal(r.ran, true, JSON.stringify(r));
  assert.equal(r.exitCode, 0, r.output);
  assert.match(r.output, /outside-blocked ERR_ACCESS_DENIED/);
  assert.match(r.output, /write-blocked ERR_ACCESS_DENIED/);
  assert.match(r.output, /spawn-blocked ERR_ACCESS_DENIED/);
  assert.match(r.output, /env clean/);
  assert.ok(r.output.includes(site));
  assert.ok(fs.existsSync(path.join(site, 'built.txt')));
  assert.ok(!fs.existsSync(path.join(outside, 'w.txt')));
  fs.rmSync(path.join(site, 'probe.js'));
  fs.rmSync(path.join(site, 'built.txt'));
});

test('exec: timeout kills the whole process group', async () => {
  fs.writeFileSync(path.join(site, 'spin.js'), 'setInterval(()=>{},1000); console.log("spinning")');
  const t0 = Date.now();
  const r = await s.exec(site, { command: 'node', args: ['spin.js'], timeoutSec: 5 });
  assert.equal(r.timedOut, true);
  assert.ok(Date.now() - t0 < 15_000);
  assert.match(r.output, /stopped after 5 s/);
  fs.rmSync(path.join(site, 'spin.js'));
});

test('approvals block installs and deploys until approved', async () => {
  fs.writeFileSync(path.join(site, 'package.json'), '{"name":"x","version":"1.0.0","scripts":{"build":"node -e \\"require(\'fs\').writeFileSync(\'b.txt\',\'1\')\\""}}');
  const asked = [];
  let release;
  const gate = new Promise((r) => (release = r));
  const sp = space({
    requestApproval: async (req) => {
      asked.push(req.title);
      await req.onPending?.('ap-1');
      return gate;
    },
  });
  const events = [];
  const pending = sp.exec(site, { command: 'npm', args: ['install'] }, { emit: async (ev) => events.push(...ev) });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(asked.length, 1);
  assert.match(asked[0], /npm install/);
  assert.ok(!fs.existsSync(path.join(site, 'node_modules')), 'nothing ran before approval');
  assert.ok(events.some((e) => e.data?.approvalId === 'ap-1'));
  release('denied');
  const res = await pending;
  assert.equal(res.ran, false);
  assert.equal(res.approval, 'denied');
  // Without an OS sandbox, even npm run build waits for an OK.
  const denied = await space({ requestApproval: async () => 'denied' }).exec(site, { command: 'npm', args: ['run', 'build'] });
  assert.equal(denied.ran, false);
  assert.ok(!fs.existsSync(path.join(site, 'b.txt')));
  // Deploy: approval first, and no token → never leaves.
  const dep = space({ requestApproval: async () => 'denied', netlifyToken: () => 'nfp_test', fetch: async () => assert.fail('network before approval') });
  assert.equal((await dep.deploy(site)).deployed, false);
  fs.rmSync(path.join(site, 'package.json'));
});

test('write / rename / delete stay inside, and checkpoints undo AI changes per file', async () => {
  const snap = s.snapshotCreate(site, { label: 'before' });
  s.write(path.join(site, 'index.html'), { content: '<h1>Bakery v2</h1>' });
  s.write(path.join(site, 'about.html'), { content: '<p>About</p>' });
  s.remove(path.join(site, 'css', 'styles.css'));
  const diff = await s.snapshotDiff(site, snap.id);
  const by = Object.fromEntries(diff.changes.map((c) => [c.rel, c.status]));
  assert.deepEqual(by, { 'index.html': 'modified', 'about.html': 'added', 'css/styles.css': 'deleted' });
  assert.match(diff.changes.find((c) => c.rel === 'index.html').diff, /\+<h1>Bakery v2<\/h1>/);
  // Reject only about.html → removed; the rest stays.
  s.snapshotRevert(site, snap.id, ['about.html']);
  assert.ok(!fs.existsSync(path.join(site, 'about.html')));
  assert.equal(fs.readFileSync(path.join(site, 'index.html'), 'utf8'), '<h1>Bakery v2</h1>');
  // Reject everything.
  s.snapshotRevert(site, snap.id);
  assert.equal(fs.readFileSync(path.join(site, 'index.html'), 'utf8'), '<h1>Bakery</h1>');
  assert.equal(fs.readFileSync(path.join(site, 'css', 'styles.css'), 'utf8'), 'h1{color:gold}');
  assert.throws(() => s.remove(site), /project folder itself/);
  assert.throws(() => s.write(path.join(site, 'index.html'), { content: 'x', expectHash: 'deadbeef' }), /changed/);
});

test('preview serves project files only, with pretty URLs', () => {
  const p = s.previewFetch(site, '');
  assert.equal(p.path, 'index.html');
  assert.equal(Buffer.from(p.data, 'base64').toString(), '<h1>Bakery</h1>');
  assert.equal(s.previewFetch(site, 'css/styles.css').mime, 'text/css');
  assert.throws(() => s.previewFetch(site, '../outside/private.txt'), /Bad preview path/);
  assert.throws(() => s.previewFetch(site, '%2e%2e/outside/private.txt'), /Bad preview path/);
});

test('git: init/commit never stage secrets; write scope needed for commit', async () => {
  fs.writeFileSync(path.join(site, '.env'), 'X=1');
  fs.symlinkSync('/etc', path.join(site, 'etc-link'));
  await s.git(site, 'init');
  const c = await s.git(site, 'commit', { message: 'first' });
  assert.equal(c.committed, true);
  const st = await s.git(site, 'status');
  assert.ok(!JSON.stringify(st).includes('.env'));
  const { execFileSync } = await import('node:child_process');
  const tracked = execFileSync('git', ['ls-files'], { cwd: site }).toString();
  assert.ok(!tracked.includes('.env'));
  assert.ok(!tracked.includes('etc-link'), 'links out of the project are never committed');
  fs.rmSync(path.join(site, 'etc-link'));
  await assert.rejects(() => d.runWorkspaceAction('ws.git', { path: site, op: 'commit' }, { space: s, granted: new Set(['workspace.read']) }), /edit files/);
  fs.rmSync(path.join(site, '.env'));
});

test('AI build coder args: bypass is stripped, no shell or web tools', () => {
  const a = d.hardenCoderArgs('/usr/bin/claude', ['-p', '--dangerously-skip-permissions', '--session-id', 'x']);
  assert.ok(!a.includes('--dangerously-skip-permissions'));
  assert.ok(a.includes('acceptEdits'));
  const i = a.indexOf('--disallowedTools');
  assert.ok(i >= 0 && a.slice(i + 1, i + 4).includes('Bash') && a.includes('WebFetch'));
  assert.deepEqual(d.hardenCoderArgs('/usr/bin/codex', ['exec']), ['exec']);
});

test('local audit never stores file contents', () => {
  const a = m.auditParams('ws.write', { path: '/x/index.html', content: 'SECRET-CONTENT-XYZ' });
  assert.ok(!JSON.stringify(a).includes('SECRET-CONTENT-XYZ'));
  assert.equal(a.content, '[18 chars]');
});

test('exec: the node fence uses the permission flag this Node supports (20 = experimental, 22+ = stable)', () => {
  assert.equal(d.nodePermissionFlag(new Set(['--permission', '--experimental-permission'])), '--permission');
  assert.equal(d.nodePermissionFlag(new Set(['--experimental-permission'])), '--experimental-permission');
  assert.equal(d.nodePermissionFlag(new Set(['--inspect'])), null);
  assert.equal(d.nodePermissionFlag(null), null);
  assert.ok(d.nodePermissionFlag(), `this Node (${process.version}) should have a permission model`);
});
