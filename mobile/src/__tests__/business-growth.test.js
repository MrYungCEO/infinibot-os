/** Growth pages: payloads, parsing and wording, and that every page they open exists. */
const fs = require('fs');
const path = require('path');

const G = require('../screens/business/growth-model');

const dir = path.join(__dirname, '../screens/business');
const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const files = fs.readdirSync(dir);

test('every page opened from a Business screen is registered', () => {
  const src = read('BusinessScreen.js');
  const map = src.slice(src.indexOf('const PAGES'), src.indexOf('};', src.indexOf('const PAGES')));
  const known = new Set([...map.matchAll(/(\w+): \w+/g)].map((m) => m[1]));
  G.GROWTH.forEach((g) => expect(known).toContain(g.key));
  for (const f of files) for (const m of read(f).matchAll(/(?<![.\w])(?:open|replace)\('(\w+)'/g)) expect([f, m[1], known.has(m[1])]).toEqual([f, m[1], true]);
});

test('a component that opens pages takes open from the page context', () => {
  for (const f of files.filter((x) => /^(sheets|tab)-/.test(x))) {
    for (const body of read(f).split(/\n(?=(?:export )?function )/)) {
      if (/(^|[^.\w])open\(/.test(body.replace(/const \{[^}]*\}/g, ''))) expect([f, body.slice(0, 50), /\bopen\b[^}]*\}[^=]*= useBiz|\{[^)]*\bopen\b/.test(body)]).toEqual([f, body.slice(0, 50), true]);
    }
  }
});

test('hours: windows are read, and wrong or backwards times are refused', () => {
  expect(G.parseHours('9:00-12:30, 14-17')).toEqual([{ start: '09:00', end: '12:30' }, { start: '14:00', end: '17:00' }]);
  expect(G.parseHours('')).toEqual([]);
  for (const bad of ['17-9', '25-26', '9', '9-10-11', 'x-y', '9:70-10']) expect(G.parseHours(bad)).toBeNull();
  expect(G.hoursText(G.parseHours('9-17'))).toBe('09:00-17:00');
});

test('editing an event type never touches its questions, routing or hosts', () => {
  const e = { id: 'e1', name: 'Call', durationMin: 45, questions: [{ id: 'q' }], hosts: ['h'], intake: {}, location: { kind: 'zoom', value: null } };
  const p = G.eventPayload(G.eventForm(e), e).eventType;
  expect(p).toMatchObject({ id: 'e1', durationMin: 45, location: { kind: 'zoom' } });
  ['questions', 'hosts', 'intake', 'assignment', 'status'].forEach((k) => expect(p).not.toHaveProperty(k));
  expect(G.eventPayload({ ...G.eventForm(), durationMin: '9999', dailyLimit: '' }).eventType).toMatchObject({ durationMin: 480, dailyLimit: null, status: 'active' });
});

test('agenda shows what still needs someone', () => {
  const a = [{ id: 1, status: 'confirmed', startsAt: 50, endsAt: 60 }, { id: 2, status: 'pending', startsAt: 30, endsAt: 40 }, { id: 3, status: 'cancelled', startsAt: 70, endsAt: 80 }, { id: 4, status: 'completed', startsAt: 1, endsAt: 2 }];
  const ids = (f) => G.agenda(a, f, 20).map((x) => x.id);
  expect(ids('upcoming')).toEqual([2, 1]);
  expect(ids('pending')).toEqual([2]);
  expect(ids('past')).toEqual([4]);
});

test('offer: money in cents, proof points may hold commas', () => {
  const v = { ...G.offerForm(), name: ' Site Sprint! ', price: '3,500.50', proof: 'Fast, and tested\nTen days', objections: 'Too soon => In spring\nbroken line' };
  const { offer } = G.offerPayload(v);
  expect(offer).toMatchObject({ name: 'Site Sprint!', priceCents: 350050, proof: ['Fast, and tested', 'Ten days'], objections: [{ objection: 'Too soon', answer: 'In spring' }] });
  expect(offer.booking.slug).toBe('site-sprint');
});

test('autopilot stays on drafts when sending is not allowed, and always stops on a reply', () => {
  const v = { ...G.autopilotForm(null, [{ id: 'o1' }]), sendMode: 'live' };
  expect(G.autopilotPayload(v, null, true).campaign).toMatchObject({ offerId: 'o1', sendMode: 'approval', stopOnReply: true, stopOnBook: true });
  expect(G.autopilotPayload(v, { id: 'a' }, false).campaign).toMatchObject({ id: 'a', sendMode: 'live' });
});

test('campaign: a saved audience wins, a hand-made one needs an email, gaps block the start', () => {
  const v = { name: ' A ', segmentId: '', audience: G.audienceForm(), steps: [{ templateId: 't', delayMinutes: 0, x: 1 }], senderId: 's', fromName: '', replyTo: '', perMinute: '', perDay: '50', stopOnReply: true, trackOpens: true, trackClicks: true, requireOptIn: false };
  expect(G.campaignPayload(v)).toMatchObject({ name: 'A', segmentId: null, segmentFilter: { lifecycle: ['lead', 'qualified'], hasEmail: true }, steps: [{ templateId: 't', delayMinutes: 0 }], perMinute: 20, perDay: 50 });
  expect(G.campaignPayload({ ...v, segmentId: 'g' }).segmentFilter).toBeUndefined();
  expect(G.campaignGaps({})).toHaveLength(2);
  expect(G.campaignGaps({ publicBaseUrl: 'x', physicalAddress: 'y' })).toEqual([]);
  expect(G.filterLabel({ lifecycle: 'lead', tag: 'vip', minScore: 40 })).toBe('Lead · #vip · score 40+');
});

test('import: a field used by another column is not offered twice', () => {
  const keys = G.mappingOptions('Mail', ['email', 'name'], { Mail: 'ignore', Who: 'name' }).map((o) => o.key);
  expect(keys).toEqual(['ignore', 'email', 'custom:mail']);
  expect(G.importCount({ willCreate: 3, willUpdate: 2 }, 'skip')).toBe(3);
  expect(G.importCount({ willCreate: 3, willUpdate: 2 }, 'update')).toBe(5);
});

test('odd input is survived', () => {
  expect(G.safeTz('Mars/Base')).toBeUndefined();
});

const web = path.join(__dirname, '../../../ui/src/ui/views/business-hub/sections');
(fs.existsSync(web) ? test : test.skip)('confirmations are at least as clear as the web: same question', () => {
  const src = fs.readdirSync(web).map((f) => fs.readFileSync(path.join(web, f), 'utf8')).join('\n');
  expect(src).toContain(G.ASK.launchLive().title.replace(/\?$/, ''));
  expect(src).toContain(G.ASK.stopCampaign().title);
});
