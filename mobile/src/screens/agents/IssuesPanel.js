/**
 * IssuesPanel — the Issues tab: the web page's log of what is broken or slow
 * (issues.list / create / update / delete, screenshots through issues.attach,
 * issues.attachment.delete and files.download). List on the left and the form
 * on the right in landscape; one over the other in portrait.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, FlatList, Image, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';

import { Button, Chip, EmptyState, Field, IconButton, RADIUS, SPACE, SegmentedControl, SkeletonRow, useUIKit } from '../../ui-kit';
import { withAlpha } from '../../theme/color-utils';
import { useDockSpace, useLayout } from '../../lib/layout/use-layout';
import { useImageAttach } from '../../chat/useImageAttach';
import {
  ISSUE_FORM, LEVELS, LEVEL_TONE, STATUSES, STATUS_LABEL, STATUS_TONE, attachCall, issueProblem, issueStats, levelLabel, listParams,
  newIssueDraft, saveIssueCall,
} from '../../lib/agents/issues-model';
import { ConfirmDialog, Dialog, Muted, Notice, PickerDialog, Section, SelectRow, ToggleRow } from './parts';
import { themedStyles } from '../../theme/themed-styles';

const errText = (e) => {
  const m = e?.message || String(e);
  return /unknown method/i.test(m) ? 'This gateway has no Issues yet. Update InfiniBot and try again.' : m;
};

export function IssuesPanel({ gateway, active = true, openIssueId }) {
  const { colors } = useUIKit();
  const { twoPane } = useLayout();
  const connected = gateway?.status === 'connected';
  const gw = useRef(gateway);
  gw.current = gateway;
  const req = useCallback((m, p) => gw.current.sendReq(m, p), []);
  const [issues, setIssues] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState({ status: '', severity: '' });
  const [open, setOpen] = useState(null); // { key, issue|null }
  const [dirty, setDirty] = useState(false);
  const [ask, setAsk] = useState(null);
  const turn = useRef(0);

  const load = useCallback(async () => {
    if (gw.current?.status !== 'connected') return;
    const mine = ++turn.current;
    setLoading(true);
    try {
      const res = await req('issues.list', listParams({ query, ...filter }));
      if (mine !== turn.current) return;
      setIssues(res?.issues || []);
      setError(null);
    } catch (e) {
      if (mine === turn.current) setError(errText(e));
    } finally {
      if (mine === turn.current) setLoading(false);
    }
  }, [req, query, filter]);
  useEffect(() => {
    if (!connected) return undefined;
    const id = setTimeout(load, query ? 300 : 0);
    return () => clearTimeout(id);
  }, [connected, load, query]);
  useEffect(() => () => { turn.current = -1; }, []);

  const close = useCallback(() => { setOpen(null); setDirty(false); }, []);
  const leave = useCallback((go) => {
    if (!dirty) { go(); return; }
    setAsk({ title: 'Leave without saving?', body: 'Your changes to this issue have not been saved.', action: 'Leave', danger: true, run: async () => { setDirty(false); go(); } });
  }, [dirty]);
  const show = (issue) => leave(() => { setDirty(false); setOpen({ key: issue ? issue.id : `new-${Date.now()}`, issue }); });

  const opened = useRef(null);
  useEffect(() => {
    if (!openIssueId || !issues || opened.current === openIssueId) return;
    const hit = issues.find((i) => i.id === openIssueId);
    if (hit) { opened.current = openIssueId; setOpen({ key: hit.id, issue: hit }); }
  }, [openIssueId, issues]);

  useEffect(() => {
    if (Platform.OS !== 'android' || !open || !active) return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { leave(close); return true; });
    return () => sub.remove();
  }, [open, active, leave, close]);

  const showList = twoPane || !open;
  return (
    <View style={styles.row} testID="issues-panel">
      <View style={[styles.flex, twoPane && open ? styles.side : null, twoPane && open ? { borderRightColor: colors.border, borderRightWidth: StyleSheet.hairlineWidth } : null, !showList && styles.gone]}>
        <IssueList {...{ issues, loading, error, query, setQuery, filter, setFilter, load, connected, gateway }} compact={twoPane && !!open} openId={open?.issue?.id} onOpen={show} onNew={() => show(null)} />
      </View>
      {open ? (
        <View style={styles.main}>
          <IssueForm
            key={open.key}
            issue={open.issue}
            req={req}
            onDirty={setDirty}
            onBack={() => leave(close)}
            ask={setAsk}
            onSaved={(issue, stay) => { setDirty(false); if (stay) setOpen((o) => (o ? { ...o, issue } : o)); else close(); void load(); }}
          />
        </View>
      ) : null}
      <ConfirmDialog ask={ask} onClose={() => setAsk(null)} />
    </View>
  );
}

function IssueList({ issues, loading, error, query, setQuery, filter, setFilter, load, connected, gateway, compact, openId, onOpen, onNew }) {
  const { colors, type } = useUIKit();
  const { compactHeight } = useLayout();
  const insets = useSafeAreaInsets();
  const dock = useDockSpace();
  const stats = useMemo(() => issueStats(issues || []), [issues]);
  const filtered = !!(query.trim() || filter.status || filter.severity);
  const header = (
    <View style={styles.listHead}>
      <View style={styles.tools}>
        <View style={styles.flex}><Field value={query} onChangeText={setQuery} placeholder="Search issues" icon="search" rightIcon={query ? 'close-circle' : undefined} onRightPress={() => setQuery('')} rightLabel="Clear search" autoCapitalize="none" autoCorrect={false} testID="issues-search" /></View>
        {compact ? <IconButton icon="add" variant="solid" onPress={onNew} accessibilityLabel="Log an issue" /> : <Button title="Log issue" icon="add" onPress={onNew} disabled={!connected} testID="issues-new" />}
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
        <Chip label="All" selected={!filter.status && !filter.severity} onPress={() => setFilter({ status: '', severity: '' })} />
        {STATUSES.map((s) => <Chip key={s} label={STATUS_LABEL[s]} selected={filter.status === s} onPress={() => setFilter((f) => ({ ...f, status: f.status === s ? '' : s }))} />)}
        {LEVELS.slice().reverse().map((s) => <Chip key={s} label={`${levelLabel(s)} severity`} selected={filter.severity === s} onPress={() => setFilter((f) => ({ ...f, severity: f.severity === s ? '' : s }))} />)}
      </ScrollView>
      {issues?.length && !compact && !compactHeight ? (
        <View style={[styles.stats, { borderColor: colors.border, backgroundColor: colors.glassPanel }]}>
          {[['open', stats.active], ['critical', stats.critical], ['resolved', stats.resolved], ['need CEO', stats.ceo]].map(([label, n]) => (
            <View key={label} style={styles.stat}>
              <Text style={[type.h2, { color: label === 'critical' && n ? colors.error : colors.text }]}>{n}</Text>
              <Text style={[type.caption, { color: colors.textMuted }]}>{label}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {error && issues ? <Notice kind="err" text={`Issues did not refresh: ${error}`} /> : null}
    </View>
  );
  const empty = !connected && !issues ? <EmptyState icon="cloud-offline-outline" title="Not connected" message="Issues show up once the app reaches your InfiniBot." actionLabel="Try again" onAction={() => gateway?.connect?.()} />
    : error && !issues ? <EmptyState icon="alert-circle-outline" title="Issues did not load" message={error} actionLabel="Try again" onAction={load} />
      : !issues ? <View>{[0, 1, 2, 3].map((i) => <SkeletonRow key={i} avatar={false} />)}</View>
        : filtered ? <EmptyState icon="search-outline" title="No issues match" message="Try another search or filter." actionLabel="Clear" onAction={() => { setQuery(''); setFilter({ status: '', severity: '' }); }} />
          : <EmptyState icon="bug-outline" title="No issues logged" message="Write down what breaks or wastes time, and track it until it is fixed." actionLabel="Log issue" onAction={onNew} />;
  return (
    <FlatList
      data={issues || []}
      keyExtractor={(i) => i.id}
      ListHeaderComponent={header}
      ListEmptyComponent={empty}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingHorizontal: compact ? SPACE.md : SPACE.lg, paddingBottom: dock.bottom + insets.bottom + SPACE.md }}
      refreshControl={<RefreshControl refreshing={loading && !!issues} onRefresh={load} tintColor={colors.primary} colors={[colors.primary]} progressBackgroundColor={colors.surface} />}
      renderItem={({ item }) => (
        <Pressable
          onPress={() => onOpen(item)}
          testID={`issue-${item.id}`}
          accessibilityRole="button"
          accessibilityLabel={`${item.title}, ${STATUS_LABEL[item.status] || item.status}`}
          style={({ pressed }) => [styles.issue, { borderColor: item.id === openId ? withAlpha(colors.primary, 0.6) : colors.border, backgroundColor: colors.glassPanel }, pressed && { opacity: 0.75 }]}
        >
          <Text style={[type.bodyStrong, { color: colors.text }]} numberOfLines={2}>{item.title}</Text>
          {item.description && !compact ? <Muted lines={2}>{item.description}</Muted> : null}
          <View style={styles.tags}>
            <Chip size="sm" label={STATUS_LABEL[item.status] || item.status} tone={STATUS_TONE[item.status]} dot />
            <Chip size="sm" label={levelLabel(item.severity)} tone={LEVEL_TONE[item.severity]} />
            {compact ? null : <Muted lines={1} style={styles.flex}>{[item.issueType, item.assignedOwner, item.dateReported].filter(Boolean).join(' · ')}</Muted>}
            {item.attachments?.length ? <View style={styles.clip}><Ionicons name="image-outline" size={14} color={colors.textMuted} /><Muted>{item.attachments.length}</Muted></View> : null}
          </View>
        </Pressable>
      )}
    />
  );
}

/** A stored screenshot, read through files.download. */
function Shot({ att, req, onOpen, onRemove, busy }) {
  const { colors } = useUIKit();
  const [state, setState] = useState({});
  useEffect(() => {
    if (att.dataUrl) { setState({ uri: att.dataUrl }); return undefined; }
    let alive = true;
    req('files.download', { path: att.path })
      .then((r) => { if (!r?.content) throw new Error('empty'); if (alive) setState({ uri: `data:${att.mimeType || 'image/png'};base64,${r.content}` }); })
      .catch(() => alive && setState({ failed: true }));
    return () => { alive = false; };
  }, [att.id, att.path, att.dataUrl, att.mimeType, req]);
  return (
    <View style={[styles.shot, { borderColor: colors.border, backgroundColor: colors.glassPanel }]}>
      <Pressable style={styles.shotBody} disabled={!state.uri} onPress={() => onOpen({ uri: state.uri, name: att.name })} accessibilityRole="button" accessibilityLabel={`Open ${att.name}`}>
        {state.uri ? <Image source={{ uri: state.uri }} style={styles.shotImg} resizeMode="cover" /> : <Muted style={styles.center}>{state.failed ? 'Did not load' : 'Loading…'}</Muted>}
      </Pressable>
      <View style={styles.shotX}><IconButton icon="trash-outline" size="sm" variant="solid" disabled={busy} onPress={onRemove} accessibilityLabel={`Remove ${att.name}`} /></View>
    </View>
  );
}

function IssueForm({ issue, req, onDirty, onBack, onSaved, ask }) {
  const { colors, type } = useUIKit();
  const { compactHeight } = useLayout();
  const insets = useSafeAreaInsets();
  const dock = useDockSpace();
  const [draft, setDraft] = useState(() => (issue ? { ...issue } : newIssueDraft()));
  const [shots, setShots] = useState(issue?.attachments || []);
  const [staged, setStaged] = useState([]);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState(null);
  const [pick, setPick] = useState(null);
  const [zoom, setZoom] = useState(null);
  const [created, setCreated] = useState(null); // saved, but a screenshot failed
  const id = issue?.id || created;

  const set = (k, v) => { setDraft((d) => ({ ...d, [k]: v })); onDirty(true); };
  const problem = issueProblem(draft);

  const upload = async (issueId, up) => {
    const call = attachCall(issueId, up);
    return req(call.method, call.params); // the stored attachment
  };
  const { attach, picking } = useImageAttach(async (img) => {
    const mimeType = img.mimeType || 'image/jpeg';
    const up = { id: `staged-${Date.now()}`, name: `screenshot-${Date.now()}.${mimeType.split('/')[1]?.replace('jpeg', 'jpg') || 'jpg'}`, mimeType, base64: img.base64, dataUrl: `data:${mimeType};base64,${img.base64}` };
    if (!id) { setStaged((s) => [...s, up]); onDirty(true); return; }
    setBusy('upload');
    setNotice(null);
    try {
      const att = await upload(id, up);
      setShots((s) => [...s, att || up]);
      onSaved({ ...draft, id, attachments: [...shots, att || up] }, true);
    } catch (e) {
      setNotice({ kind: 'err', text: `The screenshot was not added: ${errText(e)}` });
    } finally { setBusy(''); }
  });
  const removeShot = (att) => {
    if (staged.includes(att)) { setStaged((s) => s.filter((x) => x !== att)); return; }
    ask({
      title: 'Remove this screenshot?',
      body: att.name,
      action: 'Remove',
      danger: true,
      run: async () => {
        await req('issues.attachment.delete', { id: att.id });
        setShots((s) => s.filter((x) => x.id !== att.id));
        onSaved({ ...draft, id, attachments: shots.filter((x) => x.id !== att.id) }, true);
      },
    });
  };

  const save = async () => {
    setBusy('save');
    setNotice(null);
    try {
      const call = saveIssueCall(draft, id);
      const res = await req(call.method, call.params);
      const savedId = res?.id || id;
      const left = [];
      let why = '';
      for (const up of staged) {
        try {
          if (!savedId) throw new Error('the gateway did not return the new issue');
          await upload(savedId, up);
        } catch (e) { left.push(up); why = errText(e); }
      }
      if (left.length) {
        setCreated(savedId || null);
        setStaged(left);
        setNotice({ kind: 'err', text: `The issue is saved, but ${left.length} screenshot${left.length === 1 ? ' was' : 's were'} not: ${why}. Save again to retry.` });
        return;
      }
      onSaved({ ...draft, id: savedId }, false);
    } catch (e) {
      setNotice({ kind: 'err', text: `Not saved: ${errText(e)}` });
    } finally { setBusy(''); }
  };
  const remove = () => ask({
    title: 'Delete this issue?',
    body: `“${issue?.title || draft.title}” and its screenshots are deleted for good.`,
    action: 'Delete',
    danger: true,
    run: async () => { await req('issues.delete', { id }); onSaved(null, false); },
  });

  const field = (f) => {
    if (f.flag) return <ToggleRow key={f.key} title={f.label} value={draft[f.key]} onChange={(v) => set(f.key, v)} />;
    if (f.levels) {
      return (
        <View key={f.key} style={styles.gap}>
          <Muted>{f.label}</Muted>
          <SegmentedControl options={LEVELS.map((l) => ({ key: l, label: levelLabel(l) }))} value={draft[f.key]} onChange={(v) => set(f.key, v)} size="sm" />
        </View>
      );
    }
    if (f.options) {
      const name = (v) => f.labels?.[v] || v || 'Not set';
      return <SelectRow key={f.key} label={f.label} value={name(draft[f.key])} onPress={() => setPick({ title: f.label, options: f.options.map((v) => ({ value: v, label: name(v) })), value: draft[f.key], save: (v) => set(f.key, v) })} testID={`issue-field-${f.key}`} />;
    }
    return (
      <Field
        key={f.key}
        label={f.label}
        required={f.required}
        value={draft[f.key] || ''}
        onChangeText={(v) => set(f.key, v)}
        placeholder={f.date ? 'YYYY-MM-DD' : f.placeholder}
        multiline={f.area}
        rows={f.area ? 3 : undefined}
        autoCapitalize={f.date ? 'none' : undefined}
        testID={`issue-field-${f.key}`}
      />
    );
  };

  return (
    <View style={styles.flex} testID="issue-form">
      <View style={[styles.formHead, { borderBottomColor: colors.border }]}>
        <IconButton icon="chevron-back" onPress={onBack} accessibilityLabel="Back to issues" testID="issue-back" />
        <Text style={[type.h3, styles.flex, { color: colors.text }]} numberOfLines={1}>{id ? 'Edit issue' : 'Log an issue'}</Text>
        {id ? <IconButton icon="trash-outline" tone={colors.error} onPress={remove} disabled={!!busy} accessibilityLabel="Delete issue" testID="issue-delete" /> : null}
        <Button title={id ? 'Save' : 'Create'} size="sm" loading={busy === 'save'} disabled={!!busy || !!problem} onPress={save} testID="issue-save" />
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.form, { paddingBottom: dock.bottom + insets.bottom + SPACE.lg }]}>
        {notice ? <Notice {...notice} onClose={() => setNotice(null)} /> : null}
        {problem && draft.title ? <Notice kind="warn" text={problem} /> : null}
        {ISSUE_FORM.map((s, i) => <Section key={s.title} title={s.title} style={i === 0 && (compactHeight ? styles.tight : styles.first)}>{s.fields.map(field)}</Section>)}
        <Section title="Screenshots">
          <View style={styles.shots}>
            {[...shots, ...staged].map((a) => <Shot key={a.id} att={a} req={req} onOpen={setZoom} onRemove={() => removeShot(a)} busy={!!busy} />)}
          </View>
          {!id && staged.length ? <Muted>They upload when you create the issue.</Muted> : null}
          <Button title="Add a screenshot" icon="image-outline" variant="secondary" loading={picking || busy === 'upload'} disabled={!!busy} onPress={attach} />
        </Section>
      </ScrollView>
      <PickerDialog visible={!!pick} {...(pick || { options: [] })} onPick={(v) => pick.save(v)} onClose={() => setPick(null)} />
      <Dialog visible={!!zoom} title={zoom?.name || 'Screenshot'} onClose={() => setZoom(null)} full>
        {zoom ? <Image source={{ uri: zoom.uri }} style={styles.flex} resizeMode="contain" accessibilityLabel={zoom.name} /> : null}
      </Dialog>
    </View>
  );
}

const styles = themedStyles(() => ({
  flex: { flex: 1 },
  row: { flex: 1, flexDirection: 'row' },
  side: { flex: 0, flexBasis: 280, width: 280 },
  main: { flex: 1 },
  gone: { display: 'none' },
  listHead: { gap: SPACE.sm, paddingTop: SPACE.sm, paddingBottom: SPACE.md },
  tools: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm },
  chips: { gap: SPACE.sm, alignItems: 'center' },
  stats: { flexDirection: 'row', borderWidth: StyleSheet.hairlineWidth, borderRadius: RADIUS.lg, paddingVertical: SPACE.sm },
  stat: { flex: 1, alignItems: 'center' },
  issue: { borderWidth: 1, borderRadius: RADIUS.lg, padding: SPACE.md, gap: SPACE.sm, marginBottom: SPACE.sm },
  tags: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm },
  clip: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  formHead: { flexDirection: 'row', alignItems: 'center', gap: SPACE.xs, paddingHorizontal: SPACE.sm, paddingRight: SPACE.md, minHeight: 48, borderBottomWidth: StyleSheet.hairlineWidth },
  form: { paddingHorizontal: SPACE.lg, paddingTop: SPACE.sm },
  first: { marginTop: SPACE.sm },
  tight: { marginTop: 0 },
  gap: { gap: SPACE.xs },
  shots: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACE.sm },
  shot: { width: 148, height: 108, borderWidth: StyleSheet.hairlineWidth, borderRadius: RADIUS.md, overflow: 'hidden' },
  shotBody: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  shotImg: { width: '100%', height: '100%' },
  shotX: { position: 'absolute', right: 2, top: 2 },
  center: { textAlign: 'center' },
}));

export default IssuesPanel;
