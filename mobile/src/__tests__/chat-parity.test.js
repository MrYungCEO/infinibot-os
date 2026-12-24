import {
  normalizeAttachments, attachmentProblem, needsUpload, apiAttachment, uploadPath, defaultPromptFor,
  optimisticContent, slashHints, canRegenerate, regeneratePrompt, canContinue, CONTINUE_PROMPT,
  thinkingLabel, elapsedLabel, toolState, toolElapsed, responseActionMessage, RESPONSE_ACTIONS,
  mimeFor, CHAT_ATTACHMENT_MAX_BYTES, MAX_ATTACHMENTS,
} from '../chat/chat-parity';
import {
  initialScheduleState, parseScheduleRecord, applyScheduleRecord, scheduleRecordsForSession,
  scheduleStatusLabel, draftCadenceLabel, draftTargetLabel,
} from '../chat/schedule-chat-store';
import { buildTurns, reduceToolEvent, emptyLive } from '../chat/session-sync';

const B64 = 'aGVsbG8gd29ybGQ='; // "hello world" (11 bytes)

describe('attachments (web chat.send parity)', () => {
  test('one legacy image object still works', () => {
    const [a] = normalizeAttachments({ uri: 'file://x.jpg', base64: B64, mimeType: 'image/jpeg' });
    expect(a).toMatchObject({ kind: 'image', mimeType: 'image/jpeg', size: 11 });
  });

  test('arrays are capped and junk dropped', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ base64: B64, fileName: `f${i}.pdf` }));
    expect(normalizeAttachments([...many, null, {}])).toHaveLength(MAX_ATTACHMENTS);
  });

  test('mime from file extension', () => {
    expect(mimeFor('report.PDF')).toBe('application/pdf');
    expect(mimeFor('sheet.xlsx')).toMatch(/spreadsheetml/);
    expect(mimeFor('x.unknown')).toBe('application/octet-stream');
  });

  test('unsupported / empty / too large are refused with a reason', () => {
    expect(attachmentProblem({ mimeType: 'application/zip', fileName: 'a.zip', size: 4 })).toMatch(/Unsupported/);
    expect(attachmentProblem({ mimeType: 'application/pdf', fileName: 'a.pdf', size: 0 })).toMatch(/empty/);
    expect(attachmentProblem({ mimeType: 'application/pdf', fileName: 'a.pdf', size: CHAT_ATTACHMENT_MAX_BYTES + 1 })).toMatch(/25 MB/);
    expect(attachmentProblem({ mimeType: 'application/pdf', fileName: 'a.pdf', size: 10 })).toBeNull();
  });

  test('documents upload first; small images inline', () => {
    const [doc, img] = normalizeAttachments([
      { base64: B64, fileName: 'notes.pdf' },
      { base64: B64, mimeType: 'image/png' },
    ]);
    expect(needsUpload(doc)).toBe(true);
    expect(needsUpload(img)).toBe(false);
    expect(uploadPath(doc, 'abcd1234-ef', Date.UTC(2026, 10, 4))).toBe('chat-uploads/2026-11-04/abcd1234-notes.pdf');
  });

  test('chat.send attachment shapes match the web', () => {
    const [doc, img] = normalizeAttachments([
      { base64: B64, fileName: 'notes.pdf' },
      { base64: B64, mimeType: 'image/png' },
    ]);
    expect(apiAttachment(doc, { path: 'chat-uploads/x/notes.pdf', ocr: { id: 'ocr1' } })).toEqual({
      type: 'document', mimeType: 'application/pdf', fileName: 'notes.pdf', ocrId: 'ocr1', filePath: 'chat-uploads/x/notes.pdf',
    });
    // No OCR id → content goes inline (same as the web's !att.ocrId rule).
    expect(apiAttachment(doc)).toMatchObject({ type: 'document', content: B64 });
    expect(apiAttachment(img)).toEqual({ type: 'image', mimeType: 'image/png', content: B64 });
    // Secure upload result shape ({ entry: { id } }).
    expect(apiAttachment(doc, { entry: { id: 'sec1' } })).toMatchObject({ ocrId: 'sec1' });
  });

  test('default prompt + optimistic transcript content', () => {
    const atts = normalizeAttachments([{ base64: B64, mimeType: 'image/png' }, { base64: B64, fileName: 'a.pdf' }]);
    expect(defaultPromptFor(atts.slice(0, 1))).toBe('What is in this image?');
    expect(defaultPromptFor(atts)).toBe('Please look at these files.');
    const content = optimisticContent('hi', atts);
    expect(content.map((c) => c.type)).toEqual(['text', 'image', 'file']);
    const turns = buildTurns([{ id: 'u1', role: 'user', content, timestamp: 1 }]);
    expect(turns[0]).toMatchObject({ role: 'user', text: 'hi', files: [{ fileName: 'a.pdf', mimeType: 'application/pdf' }] });
  });
});

describe('slash hints', () => {
  test('"/" lists route + gateway commands', () => {
    const cmds = slashHints('/', { limit: 50 }).map((h) => h.command);
    expect(cmds).toEqual(expect.arrayContaining(['/cli claude', '/agent', '/new', '/model', '/compact']));
  });
  test('filters by prefix and closes after a full command + space', () => {
    expect(slashHints('/comp').map((h) => h.command)).toEqual(['/compact']);
    expect(slashHints('/compact ')).toEqual([]);
    expect(slashHints('hello /new')).toEqual([]);
    expect(slashHints('/new\nmore')).toEqual([]);
  });
  test('no CLI routes when CLI chat is unavailable', () => {
    expect(slashHints('/cli', { cli: false })).toEqual([]);
  });
});

describe('regenerate / continue / edit', () => {
  const turns = [
    { role: 'user', id: 'u1', text: 'first' },
    { role: 'assistant', id: 'a1', blocks: [] },
    { role: 'user', id: 'u2', text: 'second question' },
    { role: 'assistant', id: 'a2', blocks: [] },
  ];
  test('only the latest reply, only when idle', () => {
    expect(canRegenerate(turns, 'a2', false)).toBe(true);
    expect(canRegenerate(turns, 'a1', false)).toBe(false);
    expect(canRegenerate(turns, 'a2', true)).toBe(false);
    expect(regeneratePrompt(turns)).toBe('second question');
  });
  test('continue only after a turn-timeout notice', () => {
    expect(canContinue(turns, 'a2', false)).toBe(false);
    const t2 = [...turns.slice(0, 3), { role: 'assistant', id: 'a2', blocks: [], timeoutNotice: true }];
    expect(canContinue(t2, 'a2', false)).toBe(true);
    expect(CONTINUE_PROMPT).toMatch(/^Continue from where you stopped/);
  });
  test('buildTurns marks gateway turn-timeout notices', () => {
    const out = buildTurns([
      { role: 'user', content: 'q', timestamp: 1 },
      { role: 'assistant', provider: 'infinibot', model: 'turn-timeout', content: [{ type: 'text', text: 'The turn timed out.' }], timestamp: 2 },
    ]);
    expect(out[out.length - 1].timeoutNotice).toBe(true);
  });
  test('response actions wrap the reply like the web', () => {
    expect(RESPONSE_ACTIONS.map((a) => a.id)).toEqual(['summarize', 'tasks', 'draft', 'translate', 'checklist']);
    expect(responseActionMessage('Summarize.', 'body')).toBe('Summarize.\n\n<agent_response>\nbody\n</agent_response>');
  });
});

describe('thinking + tool cards', () => {
  test('elapsed labels', () => {
    expect(elapsedLabel(1000, 13_500)).toBe('12s');
    expect(elapsedLabel(0, 1)).toBe('');
    expect(thinkingLabel(1000, 81_000)).toBe('Thinking… 1m20s');
    expect(thinkingLabel(null)).toBe('Thinking…');
  });
  test('tool state + failed results from live events', () => {
    let live = { ...emptyLive(), runId: 'r1' };
    live = reduceToolEvent(live, { stream: 'tool', runId: 'r1', data: { toolCallId: 't1', name: 'exec', phase: 'start' } }, 'k');
    expect(toolState(live.tools[0])).toBe('running…');
    expect(live.tools[0].startedAt).toEqual(expect.any(Number));
    live = reduceToolEvent(live, { stream: 'tool', runId: 'r1', data: { toolCallId: 't1', name: 'exec', phase: 'result', result: 'boom', isError: true } }, 'k');
    expect(toolState(live.tools[0])).toBe('failed');
    expect(toolElapsed(live.tools[0])).toMatch(/s$/);
    expect(toolState({ result: 'ok' })).toBe('completed');
  });
  test('live turn carries startedAt for the thinking timer', () => {
    const turns = buildTurns([], { runId: 'r1', startedAt: 123, stream: '', tools: [] });
    expect(turns[0]).toMatchObject({ streaming: true, startedAt: 123 });
  });
});

describe('schedule cards store (web schedules/store.ts parity)', () => {
  const rec = (over) => ({
    id: 'sch_1', kind: 'proposal', title: 'Daily brief', note: 'Every morning', status: 'pending',
    createdAt: 10, expiresAt: Date.now() + 60_000, requester: { sessionKey: 'agent:main:main', agentId: 'main', label: null, channel: null },
    draft: { name: 'Daily brief', cadence: { kind: 'cron', expr: '0 8 * * *', tz: 'UTC' }, target: { kind: 'reminder', text: 'Check inbox' }, enabled: true },
    ...over,
  });

  test('parse accepts {record} and bare records, rejects junk', () => {
    expect(parseScheduleRecord({ record: rec() })?.id).toBe('sch_1');
    expect(parseScheduleRecord(rec())?.id).toBe('sch_1');
    expect(parseScheduleRecord({ id: 1 })).toBeNull();
  });

  test('records filter to this chat (alias-aware) and keep pending ones', () => {
    let st = initialScheduleState();
    st = applyScheduleRecord(st, rec());
    st = applyScheduleRecord(st, rec({ id: 'sch_2', requester: { sessionKey: 'agent:main:other' } }));
    st = applyScheduleRecord(st, rec({ id: 'sch_3', kind: 'card', status: 'shown', createdAt: 5, entries: [{ id: 'e', name: 'x', cadenceLabel: 'Daily', enabled: true }] }));
    expect(scheduleRecordsForSession(st, 'main').map((r) => r.id)).toEqual(['sch_3', 'sch_1']);
    expect(scheduleRecordsForSession(st, null)).toEqual([]);
    // Resolution replaces in place.
    st = applyScheduleRecord(st, rec({ status: 'confirmed' }));
    expect(st.records.filter((r) => r.id === 'sch_1')).toHaveLength(1);
    expect(scheduleStatusLabel(st.records.find((r) => r.id === 'sch_1'))).toBe('Saved');
  });

  test('labels', () => {
    expect(scheduleStatusLabel(rec())).toBe('Waiting for you');
    expect(scheduleStatusLabel(rec({ expiresAt: 1 }))).toBe('Expired');
    expect(scheduleStatusLabel(rec({ status: 'cancelled' }))).toBe('Declined');
    expect(draftCadenceLabel({ kind: 'every', everyMs: 2 * 3600_000 })).toBe('Every 2 hours');
    expect(draftCadenceLabel({ kind: 'every', everyMs: 15 * 60_000 })).toBe('Every 15 minutes');
    expect(draftCadenceLabel({ kind: 'cron', expr: '0 8 * * *', tz: 'UTC' })).toBe('Cron 0 8 * * * (UTC)');
    expect(draftTargetLabel({ kind: 'workflow', workflowId: 'w1', workflowName: 'Digest' })).toBe('Runs workflow Digest');
  });
});
