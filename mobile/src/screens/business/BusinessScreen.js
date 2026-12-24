/**
 * Business: the phone version of the web Business HQ and Business hub.
 * Six tabs over one data store, and one sheet that opens every record, list
 * and form. Same RPCs as the web; see store.js (HQ) and sheets-hub.js (hub).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, Pressable, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { HIT, SPACE, Screen, useUIKit } from '../../ui-kit';
import { usePluginAvailability } from '../../components/PluginGate';
import { openWebPath } from '../../navigation/web-link';
import { tap } from '../../utils/haptics';
import { BizContext, useQuery } from './context';
import { BizStore } from './store';
import { deriveHq } from './hq-derive';
import { PERIODS, setMoneyHidden } from './hub-model';
import { BarIcon, Empty, PillTabs, T, Toast, useWide } from './kit';
import { ConfirmPage, SheetHost } from './sheet-frame';
import { DelegatePage, FocusPage, ListPage, RecapPage, RunPage, SettingsPage, TaskFormPage } from './sheets-hq';
import { ClientFormPage, ClientPage, CompanyPage, ContactFormPage, ContactPage, DealFormPage, DealPage, DuplicatesPage, NeedsPage, StagesPage, TagContactsPage } from './sheets-hub';
import { AccountPage, ConnectPage, CreatePage, IncomePage, MappingPage, OptionsPage, PeriodPage, PrioritiesPage, ProjectFormPage, SwitcherPage } from './sheets-money';
import { ApptPage, ApptReasonPage, BookingsPage, EventTypePage, SchedulingPage, SlotPage } from './sheets-booking';
import { AutopilotFormPage, AutopilotPage, AutopilotRunPage, ImportCheckPage, ImportsPage, InboxPage, LeadJobPage, LeadSourcesPage, LeadsPage, OfferPage, OffersPage } from './sheets-outreach';
import { AudiencePage, CampaignFormPage, CampaignPage, CampaignStartPage, CampaignsPage, EmailOnePage, SenderPage, TemplatePage } from './sheets-campaigns';
import { HqTab } from './tab-hq';
import { ClientsTab, PipelineTab } from './tab-customers';
import { MoneyTab } from './tab-money';
import { ActivityTab, TeamTab } from './tab-team';
import { themedStyles } from '../../theme/themed-styles';

const PAGES = {
  item: FocusPage, list: ListPage, delegate: DelegatePage, recap: RecapPage, settings: SettingsPage, taskForm: TaskFormPage, run: RunPage, confirm: ConfirmPage,
  contact: ContactPage, company: CompanyPage, deal: DealPage, client: ClientPage, contactForm: ContactFormPage, dealForm: DealFormPage, clientForm: ClientFormPage, needs: NeedsPage, stages: StagesPage, duplicates: DuplicatesPage, tagContacts: TagContactsPage,
  account: AccountPage, connect: ConnectPage, mapping: MappingPage, income: IncomePage, period: PeriodPage, switcher: SwitcherPage, priorities: PrioritiesPage, projectForm: ProjectFormPage, create: CreatePage, options: OptionsPage,
  scheduling: SchedulingPage, appt: ApptPage, apptReason: ApptReasonPage, slot: SlotPage, eventType: EventTypePage, bookings: BookingsPage,
  offers: OffersPage, offer: OfferPage, autopilot: AutopilotPage, autopilotRun: AutopilotRunPage, autopilotForm: AutopilotFormPage, inbox: InboxPage, leads: LeadsPage, leadJob: LeadJobPage, leadSources: LeadSourcesPage, imports: ImportsPage, importCheck: ImportCheckPage,
  campaigns: CampaignsPage, campaign: CampaignPage, campaignStart: CampaignStartPage, campaignForm: CampaignFormPage, template: TemplatePage, audience: AudiencePage, sender: SenderPage, emailOne: EmailOnePage,
};
const TABS = { hq: HqTab, pipeline: PipelineTab, clients: ClientsTab, money: MoneyTab, team: TeamTab, activity: ActivityTab };
const PREFS = 'business.prefs.v1';
const HUB_KEYS = ['overview', 'rev', 'deals', 'deal:', 'pipeline', 'clients', 'client:', 'contact', 'company:', 'biz', 'hub.scheduling', 'book', 'camp', 'offers', 'autopilot', 'leads:', 'track', 'imports'];
const FRESH_MS = 60_000;
let seq = 0;
const entry = (page, props = {}) => ({ id: ++seq, page, props });

/** What each gateway event makes out of date. */
const EVENTS = {
  'kanban:changed': 'board', 'kanban:task:completed': 'board', 'clients:updated': 'hub', 'agency.ops.updated': 'hub', 'hub.changed': 'hub',
  'subagents.update': 'team', subagent_completed: 'team', subagent_failed: 'team',
};

export function BusinessScreen({ navigation, route, gateway }) {
  const [store] = useState(() => new BizStore());
  const state = useSyncExternalStore(store.subscribe, store.get, store.get);
  const connected = gateway?.status === 'connected';
  store.send = connected ? (method, params) => gateway.sendReq(method, params) : null;

  const asked = route?.params?.tab;
  const [tab, setTab] = useState(TABS[asked] ? asked : 'hq');
  useEffect(() => { if (TABS[asked]) setTab(asked); }, [asked]);
  const [ui, patchUi] = useState({});
  const setUi = useCallback((p) => patchUi((u) => ({ ...u, ...p })), []);

  // ── Saved choices ──
  const [prefs, setPrefs] = useState({ period: '30d', custom: null, hideMoney: false });
  const touched = useRef(false);
  useEffect(() => {
    AsyncStorage.getItem(PREFS).then((raw) => {
      const p = raw ? JSON.parse(raw) : null;
      if (p && !touched.current) setPrefs((was) => ({ ...was, ...p, period: PERIODS.some((x) => x.key === p.period) ? p.period : was.period }));
    }).catch(() => {});
  }, []);
  const savePrefs = useCallback((p) => { touched.current = true; setPrefs((was) => { const next = { ...was, ...p }; AsyncStorage.setItem(PREFS, JSON.stringify(next)).catch(() => {}); return next; }); }, []);
  setMoneyHidden(prefs.hideMoney);

  // ── Data ──
  const products = usePluginAvailability('products');
  store.state.productsOn = products !== 'missing' && products !== 'off';
  const load = useCallback(() => { store.invalidate(HUB_KEYS); return store.loadAll(); }, [store]);
  const loadedAt = useRef(0);
  const loadIfOld = useCallback(() => { if (store.send && Date.now() - loadedAt.current > FRESH_MS) { loadedAt.current = Date.now(); load(); } }, [store, load]);
  useEffect(() => { if (connected) { loadedAt.current = 0; loadIfOld(); } }, [connected, loadIfOld]);
  useEffect(() => navigation?.addListener?.('focus', loadIfOld), [navigation, loadIfOld]);
  useEffect(() => { const sub = AppState.addEventListener('change', (s) => { if (s === 'active') loadIfOld(); }); return () => sub.remove(); }, [loadIfOld]);
  const subscribeEvent = gateway?.subscribeEvent;
  useEffect(() => {
    if (!connected || !subscribeEvent) return undefined;
    const due = new Set();
    let timer = null;
    const flush = () => {
      timer = null;
      const now = new Set(due); due.clear();
      if (now.has('board')) { store.loadBoard(); store.loadProgress(); store.loadObjects(); }
      if (now.has('hub')) store.invalidate(HUB_KEYS);
      if (now.has('team')) store.loadTeam();
    };
    const offs = Object.entries(EVENTS).map(([event, what]) => subscribeEvent(event, () => { due.add(what); timer = timer || setTimeout(flush, 2500); }));
    return () => { clearTimeout(timer); offs.forEach((off) => off?.()); };
  }, [connected, subscribeEvent, store]);

  const ready = Boolean(state.boardAt && state.objectsAt);
  const { projects, tasks, objects, progress } = state;
  const hq = useMemo(() => deriveHq({ projects, tasks, objects, progressData: progress, boardReady: ready }), [projects, tasks, objects, progress, ready]);
  const clean = ready && !state.boardError && !Object.keys(state.objectErrors).length;
  const metrics = JSON.stringify(hq.metrics);
  useEffect(() => { if (clean && connected && progress) store.snapshot(JSON.parse(metrics)); }, [clean, connected, metrics, Boolean(progress), store]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Sheet and navigation ──
  const [stack, setStack] = useState([]);
  const nav = useMemo(() => {
    const open = (page, props) => setStack((s) => [...s, entry(page, props)]);
    const close = () => setStack([]);
    const leave = (fn) => { close(); setTimeout(fn, 280); };
    return {
      open, close, leave, back: () => setStack((s) => s.slice(0, -1)),
      replace: (page, props) => setStack((s) => (page ? [...s.slice(0, -1), entry(page, props)] : s.slice(0, -1))),
      openItem: (item, pane) => open('item', { item, pane }), openList: (title, items, hint) => open('list', { title, items, hint }), openRecord: (kind, id) => open(kind, { id }),
      web: (path, title) => leave(() => openWebPath(navigation, path, title)),
      agency: (section, params) => leave(() => navigation.navigate('AgencyOperationsModal', { section, ...params, at: Date.now() })),
      goTab: (key, patch) => { close(); if (patch) setUi(patch); setTab(key); },
    };
  }, [navigation, setUi]);

  const agencies = state.cache['clients:agency']?.data;
  useEffect(() => { if (connected) store.query('clients:agency', 'hub.clients.list', { limit: 1 }, { maxAge: 300_000 }); }, [connected, store]);

  const savePriorities = useCallback(async (businessId, ids) => {
    const r = await store.act('business.priorities.set', { businessId, priorities: ids }, 'Priorities saved');
    if (r) store.patchCache('biz:list', (d) => ({ ...d, businesses: d.businesses.map((b) => (b.id === businessId ? { ...b, priorities: r.priorities || ids } : b)) }));
  }, [store]);
  const base = {
    store, state, hq, connected, navigation, ui, setUi, ...nav, agencyId: agencies?.agencyId,
    period: prefs.period, custom: prefs.custom, setPeriod: (period, custom) => savePrefs({ period, custom: custom || prefs.custom }), hideMoney: prefs.hideMoney,
  };
  return (
    <BizContext.Provider value={base}>
      <WithBusiness savePriorities={savePriorities}>
        <Shell tab={tab} setTab={setTab} stack={stack} load={load} savePrefs={savePrefs} gateway={gateway} />
      </WithBusiness>
    </BizContext.Provider>
  );
}

/** Adds the active business, read through the same cache as everything else. */
function WithBusiness({ children, savePriorities }) {
  const ctx = React.useContext(BizContext);
  const businesses = useQuery('biz:list', 'business.list', {}, { maxAge: 300_000 });
  const business = businesses.data?.businesses?.find((b) => b.id === businesses.data.activeId) || null;
  return <BizContext.Provider value={{ ...ctx, businesses, business, priorities: business?.priorities || [], savePriorities: (ids) => savePriorities(business.id, ids) }}>{children}</BizContext.Provider>;
}

function Shell({ tab, setTab, stack, load, savePrefs, gateway }) {
  const ctx = React.useContext(BizContext);
  const { state, store, hq, business, businesses, navigation, open, hideMoney, connected } = ctx;
  const { colors } = useUIKit();
  const wide = useWide();
  const [pulling, setPulling] = useState(false);
  const refresh = async () => { setPulling(true); try { await load(); } finally { setPulling(false); } };
  const Tab = TABS[tab];
  const running = (state.runs || []).filter((r) => /running|active|progress|working/i.test(r.status || '')).length;
  const tabs = [
    { key: 'hq', label: 'HQ', count: hq.needsYou > 99 ? '99+' : hq.needsYou || undefined }, { key: 'pipeline', label: 'Pipeline' }, { key: 'clients', label: 'Clients' }, { key: 'money', label: 'Money' },
    { key: 'team', label: 'Team', count: running || undefined }, { key: 'activity', label: 'Activity' },
  ];
  const strip = <PillTabs tabs={tabs} value={tab} onChange={setTab} label="Business sections" style={wide ? { flex: 1, flexShrink: 1 } : null} />;
  const name = business?.name || (businesses.data ? 'Business' : businesses.error ? 'Business' : '');
  const header = (
    <View style={styles.header}>
      <View style={styles.top}>
        {navigation?.canGoBack?.() ? <BarIcon icon="chevron-back" label="Back" onPress={() => navigation.goBack()} /> : <View style={{ width: SPACE.sm }} />}
        <Pressable onPress={() => { tap(); open('switcher'); }} accessibilityRole="button" accessibilityLabel={`Business: ${name || 'loading'}. Switch`} style={({ pressed }) => [styles.name, wide && { flexGrow: 0, flexShrink: 0, flexBasis: 'auto', maxWidth: 200 }, pressed && { opacity: 0.6 }]}>
          <T v="h3" lines={1} style={{ flexShrink: 1 }} accessibilityRole="header">{name || 'Business'}</T><Ionicons name="chevron-down" size={14} color={colors.textMuted} />
        </Pressable>
        {wide ? strip : null}
        <BarIcon icon={hideMoney ? 'eye-off-outline' : 'eye-outline'} on={hideMoney} label={hideMoney ? 'Show amounts' : 'Hide amounts'} onPress={() => savePrefs({ hideMoney: !hideMoney })} />
        <BarIcon icon="refresh" label="Refresh" busy={pulling || (state.boardLoading && Boolean(state.boardAt))} onPress={refresh} />
        <BarIcon icon="add" primary label="Create" onPress={() => open('create')} />
      </View>
      {wide ? null : strip}
    </View>
  );
  const offline = !connected;
  const plugin = usePluginAvailability('business-agency');
  const gated = (plugin === 'off' || plugin === 'missing') && tab !== 'hq' && tab !== 'team';
  return (
    <View style={{ flex: 1 }}>
      <Screen dockSpace padded={false} header={header} refreshing={pulling} onRefresh={refresh} contentStyle={styles.content} key={tab} testID="business-screen">
        {offline ? <Empty icon="cloud-offline-outline" text="Not connected to your gateway" hint={state.boardAt ? 'Showing what loaded last. Changes need a connection.' : 'Your business loads as soon as it answers.'} action="Retry" onAction={() => gateway?.connect?.()} /> : null}
        {offline && !state.boardAt ? null : gated ? <Empty icon="extension-puzzle-outline" text="Turn on Business & Agency" hint="Pipeline, clients, money and activity come from this plugin." action="Plugins" onAction={() => navigation.navigate('PluginsModal', { pluginId: 'business-agency' })} /> : <Tab />}
      </Screen>
      {stack.length ? null : <Toast toast={state.toast} onDismiss={() => store.dismissToast()} bottom={104} />}
      <SheetHost stack={stack} pages={PAGES} onClose={ctx.close} />
    </View>
  );
}

const styles = themedStyles(() => ({
  header: { paddingBottom: 2 },
  top: { flexDirection: 'row', alignItems: 'center', minHeight: HIT.min + 2, paddingRight: 6 },
  name: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: HIT.min, paddingHorizontal: 6 },
  content: { gap: SPACE.md, paddingHorizontal: SPACE.md, paddingTop: 6 },
}));

export default BusinessScreen;
