import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { summarizeStateDir, findMissingData, profileFor } = require('./data-locator');

let home;
const write = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(data)); };

// A configured folder the way a fresh install leaves it: config + main agent with one chat.
function freshProfile(dir) {
  write(path.join(dir, 'infinibot.json'), { agents: { list: [{ id: 'main' }] } });
  write(path.join(dir, 'agents', 'main', 'sessions', 'sessions.json'), { 'agent:main:main': {} });
}
// The user's real work: custom agents with chats and an agent group chat.
function userProfile(dir) {
  write(path.join(dir, 'infinibot.json'), { agents: { list: [{ id: 'main' }, { id: 'alpha-scout' }, { id: 'beta-writer' }] } });
  write(path.join(dir, 'agents', 'main', 'sessions', 'sessions.json'), {
    'agent:main:main': {},
    'agent:main:groupchat-mxmxwzmpw689': {},
  });
  write(path.join(dir, 'agents', 'alpha-scout', 'sessions', 'sessions.json'), { 'agent:alpha-scout:main': {}, 'agent:alpha-scout:gcmember-mxmxwzmpw689': {} });
  write(path.join(dir, 'agents', 'beta-writer', 'sessions', 'sessions.json'), { 'agent:beta-writer:main': {} });
}

beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-locator-')); });
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

describe('data-locator', () => {
  it('counts agents with chats and group chats (member sessions are not group chats)', () => {
    userProfile(path.join(home, '.infinibot'));
    const s = summarizeStateDir(path.join(home, '.infinibot'));
    expect(s).toMatchObject({ exists: true, configured: true, agentsWithChats: 3, groupChats: 1, sessions: 5 });
    expect(s.agentIds).toEqual(['alpha-scout', 'beta-writer', 'main']);
  });

  it('offers the old folder when the app opens an empty profile and ~/.infinibot holds the agents + group chats', () => {
    userProfile(path.join(home, '.infinibot'));
    freshProfile(path.join(home, '.infinibot-desktop'));
    const r = findMissingData({ homedir: home, current: path.join(home, '.infinibot-desktop') });
    expect(r.found?.dir).toBe(path.join(home, '.infinibot'));
    expect(profileFor(r.found.dir, home)).toEqual({ stateProfile: 'shared', stateDir: null });
  });

  it('finds data left in the separate desktop profile or a custom folder', () => {
    freshProfile(path.join(home, '.infinibot'));
    const custom = path.join(home, 'D-drive', 'InfiniBotData');
    userProfile(custom);
    const r = findMissingData({ homedir: home, current: path.join(home, '.infinibot'), customDir: custom });
    expect(r.found?.dir).toBe(custom);
    expect(profileFor(custom, home)).toEqual({ stateProfile: 'custom', stateDir: custom });
    userProfile(path.join(home, '.infinibot-desktop'));
    expect(profileFor(path.join(home, '.infinibot-desktop'), home).stateProfile).toBe('separate');
  });

  it('never offers anything when the open folder already has the user\'s data', () => {
    userProfile(path.join(home, '.infinibot'));
    userProfile(path.join(home, '.infinibot-desktop'));
    expect(findMissingData({ homedir: home, current: path.join(home, '.infinibot') }).found).toBeNull();
  });

  it('respects "Keep this folder" and ignores empty / missing folders', () => {
    userProfile(path.join(home, '.infinibot-desktop'));
    freshProfile(path.join(home, '.infinibot'));
    const dismissed = [path.join(home, '.infinibot-desktop')];
    expect(findMissingData({ homedir: home, current: path.join(home, '.infinibot'), dismissed }).found).toBeNull();
    fs.rmSync(path.join(home, '.infinibot-desktop'), { recursive: true });
    expect(findMissingData({ homedir: home, current: path.join(home, '.infinibot') }).found).toBeNull();
  });

  it('is read-only: the folders are byte-for-byte unchanged afterwards', () => {
    userProfile(path.join(home, '.infinibot'));
    const before = fs.readFileSync(path.join(home, '.infinibot', 'agents', 'main', 'sessions', 'sessions.json'), 'utf8');
    findMissingData({ homedir: home, current: path.join(home, '.infinibot-desktop') });
    expect(fs.existsSync(path.join(home, '.infinibot-desktop'))).toBe(false);
    expect(fs.readFileSync(path.join(home, '.infinibot', 'agents', 'main', 'sessions', 'sessions.json'), 'utf8')).toBe(before);
  });
});
