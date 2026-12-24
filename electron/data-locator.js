'use strict';
// Finds the InfiniBot data folders on this computer and counts what each one
// holds (agents with chats, group chats, chat sessions). Read-only: it never
// writes, moves, merges or deletes anything.
//
// Used on launch (main.js): when the folder the app is about to open is empty
// (a fresh profile) but another known InfiniBot folder on this computer holds
// the user's agents / group chats, the app offers to open THAT folder instead.
// The user's own data then re-appears with one click and nothing is copied.
//
// Known folders: <home>/.infinibot (the default, also npm/CLI installs),
// <home>/.infinibot-desktop ("Separate desktop profile"), and a folder picked on
// the first-launch screen (electron-store `stateDir`).

const fs = require('fs');
const path = require('path');

const GROUP_CHAT_RE = /^agent:[^:]+:groupchat-/;

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** What one state dir holds. Never throws. */
function summarizeStateDir(dir) {
  const out = { dir, exists: false, configured: false, agentIds: [], agentsWithChats: 0, groupChats: 0, sessions: 0 };
  try {
    if (!dir || !fs.statSync(dir).isDirectory()) return out;
  } catch { return out; }
  out.exists = true;
  const cfg = readJson(path.join(dir, 'infinibot.json'));
  out.configured = Boolean(cfg);
  let agentDirs = [];
  try {
    agentDirs = fs.readdirSync(path.join(dir, 'agents'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {/* no agents dir */}
  out.agentIds = agentDirs.slice().sort();
  for (const id of agentDirs) {
    const store = readJson(path.join(dir, 'agents', id, 'sessions', 'sessions.json'));
    if (!store || typeof store !== 'object') continue;
    const keys = Object.keys(store);
    if (keys.length) out.agentsWithChats += 1;
    out.sessions += keys.length;
    for (const k of keys) if (GROUP_CHAT_RE.test(k) && !/:gcmember-/.test(k)) out.groupChats += 1;
  }
  return out;
}

/** A folder that looks like a brand-new profile (nothing the user made yet). */
function looksEmpty(s) {
  return !s.exists || (s.groupChats === 0 && s.agentsWithChats <= 1 && s.sessions <= 2);
}

/** A folder that clearly holds the user's work. */
function hasUserData(s) {
  return s.exists && s.configured && (s.groupChats > 0 || s.agentsWithChats > 1 || s.sessions > 2);
}

function richness(s) {
  return s.groupChats * 1000 + s.agentsWithChats * 100 + s.sessions;
}

/** The known data folders for this computer, de-duplicated, current first. */
function candidateDirs({ homedir, current, customDir }) {
  const list = [current, path.join(homedir, '.infinibot'), path.join(homedir, '.infinibot-desktop'), customDir]
    .filter((d) => typeof d === 'string' && d.trim())
    .map((d) => path.resolve(d));
  return [...new Set(list)];
}

/**
 * Should the app offer to open another folder? Returns
 * { current, found } where `found` is the richest other folder holding the
 * user's data, or null when the current folder already has data / nothing else
 * does / the user already said "keep this folder" for that folder.
 */
function findMissingData({ homedir, current, customDir, dismissed = [], summarize = summarizeStateDir }) {
  const dirs = candidateDirs({ homedir, current, customDir });
  const cur = summarize(path.resolve(current));
  if (!looksEmpty(cur)) return { current: cur, found: null };
  const skip = new Set((dismissed || []).map((d) => path.resolve(d)));
  let best = null;
  for (const d of dirs) {
    if (d === path.resolve(current) || skip.has(d)) continue;
    const s = summarize(d);
    if (!hasUserData(s)) continue;
    if (!best || richness(s) > richness(best)) best = s;
  }
  return { current: cur, found: best };
}

/** The electron-store profile values that open `dir` (see main.js resolveExistingInstallChoice). */
function profileFor(dir, homedir) {
  const d = path.resolve(dir);
  if (d === path.resolve(homedir, '.infinibot')) return { stateProfile: 'shared', stateDir: null };
  if (d === path.resolve(homedir, '.infinibot-desktop')) return { stateProfile: 'separate', stateDir: null };
  return { stateProfile: 'custom', stateDir: d };
}

function describe(s) {
  const parts = [];
  parts.push(`${s.agentsWithChats} agent${s.agentsWithChats === 1 ? '' : 's'} with chats`);
  parts.push(`${s.groupChats} group chat${s.groupChats === 1 ? '' : 's'}`);
  parts.push(`${s.sessions} chat${s.sessions === 1 ? '' : 's'} in total`);
  return parts.join(', ');
}

module.exports = { summarizeStateDir, findMissingData, candidateDirs, profileFor, looksEmpty, hasUserData, describe };
