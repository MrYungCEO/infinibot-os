import React, { useCallback, useMemo, useRef, useState, useEffect } from 'react';
import { StatusBar } from 'expo-status-bar';
import { View, Text, Platform, TouchableOpacity, Linking } from 'react-native';
import * as ExpoNotifications from 'expo-notifications';
import {
  registerForPushNotificationsAsync,
  openSystemNotificationSettings,
} from './src/services/notifications';
import { NavigationContainer } from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SafeAreaProvider, SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';

// Screens
import { ChatScreen } from './src/screens/ChatScreen';
import { GlassesScreen } from './src/screens/GlassesScreen';
import { KanbanScreen } from './src/screens/KanbanScreen';
import AutonomyScreen from './src/screens/AutonomyScreen';
import TaskActivityScreen from './src/screens/TaskActivityScreen';
import { WorkflowsScreen } from './src/screens/WorkflowsScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { VideoScreen } from './src/screens/VideoScreen';
import { ScheduleScreen } from './src/screens/ScheduleScreen';
import { ClientsScreen } from './src/screens/ClientsScreen';
import { BusinessCommandCenter } from './src/screens/BusinessCommandCenter';
import { ExecutiveCommandCenterScreen } from './src/screens/ExecutiveCommandCenterScreen';
import { OperationsCommandCenterScreen } from './src/screens/OperationsCommandCenterScreen';
import { OpsAgentsScreen } from './src/screens/OpsAgentsScreen';
import { AgencyControlCenterScreen } from './src/screens/AgencyControlCenterScreen';
import { DatabasesScreen } from './src/screens/DatabasesScreen';
import { CreditsScreen } from './src/screens/CreditsScreen';
import { BusinessProfileScreen } from './src/screens/BusinessProfileScreen';
import { IncomeStreamsScreen } from './src/screens/IncomeStreamsScreen';
import { AgentsScreen } from './src/screens/AgentsScreen';
import { CronScreen } from './src/screens/CronScreen';
import { MemoryScreen } from './src/screens/MemoryScreen';
import { NeuralMeshScreen } from './src/screens/NeuralMeshScreen';
import { MeshGamificationScreen } from './src/screens/MeshGamificationScreen';
import { FederationDirectoryScreen } from './src/screens/FederationDirectoryScreen';
import { TerminalsScreen } from './src/screens/TerminalsScreen';
import { HardwareScreen } from './src/screens/HardwareScreen';
import { CampaignsScreen } from './src/screens/CampaignsScreen';
import { DisciplineScreen } from './src/screens/DisciplineScreen';
import { DisciplineBlockDetailScreen } from './src/screens/discipline/DisciplineBlockDetailScreen';
import { DisciplineSettingsScreen } from './src/screens/discipline/DisciplineSettingsScreen';
import { DisciplineLogScreen } from './src/screens/discipline/DisciplineLogScreen';
import { NotificationsCenterScreen } from './src/screens/NotificationsCenterScreen';
import { NotificationDetailScreen } from './src/screens/NotificationDetailScreen';
import { NotificationsPreferencesScreen } from './src/screens/NotificationsPreferencesScreen';
import { ReportsScreen } from './src/screens/ReportsScreen';
import { OversightScreen } from './src/screens/OversightScreen';
import { WorkspaceScreen } from './src/screens/workspace/WorkspaceScreen';
import { AgencyDailyScreen } from './src/screens/agency/AgencyDailyScreen';
import { AgencyOperationsScreen } from './src/screens/agency/AgencyOperationsScreen';
import { AgencyTopologyScreen } from './src/screens/agency/AgencyTopologyScreen';
import { ProductCatalogScreen } from './src/screens/products/ProductCatalogScreen';
import { WhiteboardScreen } from './src/screens/whiteboard/WhiteboardScreen';
import { ContentPagesScreen } from './src/screens/content/ContentPagesScreen';
import { ScriptEditorScreen } from './src/screens/content/ScriptEditorScreen';
import { ContentGenerationScreen } from './src/screens/content/ContentGenerationScreen';
import { ContentIntelScreen } from './src/screens/content/ContentIntelScreen';
import { CMOChatScreen } from './src/screens/content/CMOChatScreen';
import { TrendsScreen } from './src/screens/content/TrendsScreen';
import { GrowthScreen } from './src/screens/content/GrowthScreen';
import GridScreen from './src/screens/GridScreen';
import WebSurfaceScreen from './src/screens/WebSurfaceScreen';
import { PluginsScreen } from './src/screens/PluginsScreen';
import { ApprovalsScreen } from './src/screens/ApprovalsScreen';
import { useApprovalPush } from './src/approvals/approval-push';
import { ConnectionsScreen } from './src/screens/ConnectionsScreen';
import { ConnectionChooserScreen } from './src/screens/ConnectionChooserScreen';
import { InfiniCallScreen } from './src/screens/InfiniCallScreen';
import { allowRotation } from './src/infini/orientation';
import { KnowledgeGraphScreen } from './src/screens/KnowledgeGraphScreen';
// Native group-A pages (were web-routed through WebSurfaceModal).
import { LearnScreen } from './src/screens/learn/LearnScreen';
import { InboxScreen } from './src/screens/inbox/InboxScreen';
import { CommsScreen } from './src/screens/comms/CommsScreen';
import { DocumentsScreen } from './src/screens/documents/DocumentsScreen';
import { VaultScreen } from './src/screens/vault/VaultScreen';
import { FilesScreen } from './src/screens/files/FilesScreen';
import { SecureFilesScreen } from './src/screens/files/SecureFilesScreen';
import { GoalsPhasesScreen } from './src/screens/goals/GoalsPhasesScreen';

// Connection profiles (cloud / self-hosted), plugins, deep links
import { CloudAuthProvider } from './src/connection/CloudAuth';
import { loadProfiles, getActiveProfile, subscribeProfiles, saveAndActivateProfile, activeAuthHeaders } from './src/connection/profile-store';
import { configureI18nGateway } from './src/i18n';
import { httpOriginFromWs } from './src/connection/connection-logic';
import { makeSelfHostedProfile, buildConnectAuth, buildCredentialOffer } from './src/connection/connection-logic';
import { probeGateway } from './src/connection/probe';
import { suggestWebConnection, bakedGatewayUrl, bakedGatewaySecret } from './src/connection/web-origin';
import { ConnectionBanner } from './src/components/ConnectionBanner';
import { usePluginSync, getPluginList, subscribePlugins } from './src/plugins/plugin-store';
import { resolveDeepLink, resolveDestination, deepLinkFromNotificationData } from './src/navigation/deep-links';
import { setDeepLinkHandler, openDeepLink, setAlertHandler, openAlert } from './src/navigation/deep-link-dispatcher';
import {
  DEFAULT_TAB, launchLinkFromUrl, fallbackRouteForUnknownLink,
  createPushTapGate, alertFromPushResponse, routeForAlertTap,
} from './src/navigation/launch-routing';
import AsyncStorage from '@react-native-async-storage/async-storage';

// Components
import { FloatingDock } from './src/components/FloatingDock';
import { DockLane } from './src/lib/layout/use-layout';
import { NotificationBanner } from './src/components/NotificationBanner';
import { Launchpad } from './src/components/Launchpad';
import { navigateToScreen, openVoice, flattenScreens, APP_UTILITIES } from './src/navigation/screen-registry';
import { NATIVE_PLUGIN_PAGES } from './src/plugins/plugin-nav';
import { FederationTransferDrawer } from './src/components/FederationTransferDrawer';
import { AgentPromptHost } from './src/user-input/AgentPromptHost';
import { MoreScreen } from './src/screens/MoreScreen';
import { navHeaderOptions } from './src/navigation/NavHeader';
import { screenErrorLayout, tabSceneStyle, tabScreenLayout } from './src/components/ScreenErrorBoundary';

// KIS Phase 1 business objects (Wave M1 parity). These live in the Business
// stack; the gateway serves opportunity.*/product.*/decision.*/risk.*/
// commitment.*/person.*/objrel.* after the restart that registers them, and the
// screens show an explanatory empty/error state until then.
import { OpportunitiesScreen } from './src/screens/OpportunitiesScreen';
import { ProductsScreen } from './src/screens/ProductsScreen';
import { DecisionsScreen } from './src/screens/DecisionsScreen';
import { RisksScreen } from './src/screens/RisksScreen';
import { CommitmentsScreen } from './src/screens/CommitmentsScreen';
import { PeopleScreen } from './src/screens/PeopleScreen';

// Font loading
import { useFonts } from './src/hooks/useFonts';

// Hooks
import { useGateway } from './src/hooks/useGateway';
import { useBrowserPanelGateway } from './src/chat/rich/browser-panel-gateway';
import { useChatSync } from './src/chat/useChatSync';
import { useNotifications } from './src/hooks/useNotifications';
import { COLORS } from './src/constants/theme';
import { ThemeProvider, useTheme } from './src/theme/ThemeProvider';
import { themedStyles } from './src/theme/themed-styles';
import { ScreenBackdrop, ScreenFrame } from './src/components/ScreenBackdrop';
import { BarGlass } from './src/ui-kit/Glass';
import { ConnectStage } from './src/components/connection/ConnectStage';
import { AmbientBackground } from './src/components/AmbientBackground';
import { getNotionApiKey } from './src/utils/storage';
import { setNotionApiKey as setNotionServiceApiKey } from './src/services/notionApi';

// Every screen works in both orientations (see src/infini/orientation.js).
void allowRotation();

const Tab = createBottomTabNavigator();
const Stack = createNativeStackNavigator();

// ============================================================
// Stack Navigators
// ============================================================

// Discipline Stack
function DisciplineStackScreen({ gateway }) {
  return (
    <Stack.Navigator
      screenLayout={stackLayout}
      screenOptions={{
        headerShown: false,
        contentStyle: SCREEN_BG,
      }}
    >
      <Stack.Screen name="DisciplineMain">
        {(props) => <DisciplineScreen {...props} gateway={gateway} />}
      </Stack.Screen>
      <Stack.Screen name="DisciplineBlockDetail" options={{ presentation: 'modal' }}>
        {(props) => <DisciplineBlockDetailScreen {...props} />}
      </Stack.Screen>
      <Stack.Screen name="DisciplineSettings" options={{ presentation: 'modal' }}>
        {(props) => <DisciplineSettingsScreen {...props} />}
      </Stack.Screen>
      <Stack.Screen name="DisciplineLog" options={{ presentation: 'modal' }}>
        {(props) => <DisciplineLogScreen {...props} />}
      </Stack.Screen>
    </Stack.Navigator>
  );
}

// Autonomy Stack
function AutonomyStackScreen({ gateway }) {
  return (
    <Stack.Navigator screenLayout={stackLayout} screenOptions={{ headerShown: false, contentStyle: SCREEN_BG }}>
      <Stack.Screen name="AutonomyMain">
        {(props) => <AutonomyScreen {...props} gateway={gateway} />}
      </Stack.Screen>
      <Stack.Screen name="TaskActivity">
        {(props) => <TaskActivityScreen {...props} gateway={gateway} />}
      </Stack.Screen>
    </Stack.Navigator>
  );
}

// Business Stack — the "Business" tab. Home is the AgencyControlCenter (full
// Agency Operations control center, 1:1 with the web "Business" nav group).
// The native agency sub-screens it routes to are registered here so the hub's
// tiles push in-stack; the heavy web surfaces open via the root WebSurfaceModal.
function BusinessStackScreen({ gateway }) {
  useTheme();
  return (
    <Stack.Navigator
      screenLayout={stackLayout}
      screenOptions={{
        headerShown: true,
        ...navHeaderOptions,
        headerTransparent: true,
        contentStyle: SCREEN_BG,
      }}
    >
      <Stack.Screen name="AgencyControlCenter" options={{ headerShown: false }}>
        {(props) => <AgencyControlCenterScreen {...props} gateway={gateway} />}
      </Stack.Screen>
      <Stack.Screen name="Clients" options={{ headerTitle: 'CRM' }}>
        {(props) => <ClientsScreen {...props} gateway={gateway} />}
      </Stack.Screen>
      <Stack.Screen name="Kanban" options={{ headerTitle: 'Projects & Kanban' }}>
        {(props) => <KanbanScreen {...props} gateway={gateway} />}
      </Stack.Screen>
      <Stack.Screen name="Databases" options={{ headerTitle: 'Notion Databases' }}>
        {(props) => <DatabasesScreen {...props} gateway={gateway} />}
      </Stack.Screen>
      <Stack.Screen name="IncomeStreams" options={{ headerTitle: 'Business Income' }}>
        {(props) => <IncomeStreamsScreen {...props} gateway={gateway} />}
      </Stack.Screen>
      <Stack.Screen name="BusinessProfile" options={{ headerTitle: 'Business Profile' }}>
        {(props) => <BusinessProfileScreen {...props} gateway={gateway} />}
      </Stack.Screen>
      <Stack.Screen name="BusinessCommandCenter" options={{ headerTitle: 'Command Center', headerShown: false }}>
        {(props) => <BusinessCommandCenter {...props} gateway={gateway} />}
      </Stack.Screen>

      {/* KIS Phase 1 business objects. headerShown:false — each renders its own
          <AppHeader>. Appended at the end of the stack per MASTER §11. */}
      <Stack.Screen name="Opportunities" options={{ headerTitle: 'Opportunities', headerShown: false }}>
        {(props) => <OpportunitiesScreen {...props} gateway={gateway} />}
      </Stack.Screen>
      <Stack.Screen name="ProductRegistry" options={{ headerTitle: 'Product Registry', headerShown: false }}>
        {(props) => <ProductsScreen {...props} gateway={gateway} />}
      </Stack.Screen>
      <Stack.Screen name="Decisions" options={{ headerTitle: 'Decisions', headerShown: false }}>
        {(props) => <DecisionsScreen {...props} gateway={gateway} />}
      </Stack.Screen>
      <Stack.Screen name="Risks" options={{ headerTitle: 'Risks', headerShown: false }}>
        {(props) => <RisksScreen {...props} gateway={gateway} />}
      </Stack.Screen>
      <Stack.Screen name="Commitments" options={{ headerTitle: 'Commitments', headerShown: false }}>
        {(props) => <CommitmentsScreen {...props} gateway={gateway} />}
      </Stack.Screen>
      <Stack.Screen name="People" options={{ headerTitle: 'People', headerShown: false }}>
        {(props) => <PeopleScreen {...props} gateway={gateway} />}
      </Stack.Screen>
      {/* KIS Phase 1 command centers (§15-§21). Each renders its own AppHeader. */}
      <Stack.Screen name="ExecutiveCommandCenter" options={{ headerTitle: 'Executive Command Center', headerShown: false }}>
        {(props) => <ExecutiveCommandCenterScreen {...props} gateway={gateway} />}
      </Stack.Screen>
      <Stack.Screen name="OperationsCommandCenter" options={{ headerTitle: 'Operations Command Center', headerShown: false }}>
        {(props) => <OperationsCommandCenterScreen {...props} gateway={gateway} />}
      </Stack.Screen>
      <Stack.Screen name="OpsAgents" options={{ headerTitle: 'Ops Agents', headerShown: false }}>
        {(props) => <OpsAgentsScreen {...props} gateway={gateway} />}
      </Stack.Screen>
    </Stack.Navigator>
  );
}

// ============================================================
// Navigation Theme & Icons
// ============================================================

// Every stack screen paints its own page: an opaque base colour, then the
// shared background photo (components/ScreenBackdrop). On iOS and Android a
// native-stack screen is its own native view, so a transparent one shows the
// white window, never the app behind it. SCREEN_BG covers the first frame.
// Tab scenes are transparent: they sit inside MainTabs and share its page.
const SCREEN_BG = { get backgroundColor() { return COLORS.background; } };
// These hold another stack, whose screens bring their own page.
const NESTED_STACKS = new Set(['AutonomyModal', 'DisciplineModal']);
function stackLayout(props) {
  return (
    <ScreenFrame route={props.route} options={props.options} bare={NESTED_STACKS.has(props.route.name)}>
      {screenErrorLayout(props)}
    </ScreenFrame>
  );
}

const navTheme = {
  dark: true,
  colors: {
    primary: COLORS.primary,
    // Transparent so the page behind each screen (ScreenFrame) shows through.
    background: 'transparent',
    card: COLORS.surface,
    text: COLORS.text,
    border: COLORS.border,
    notification: COLORS.primary,
  },
  fonts: {
    regular: { fontFamily: 'System', fontWeight: '400' },
    medium: { fontFamily: 'System', fontWeight: '500' },
    bold: { fontFamily: 'System', fontWeight: '700' },
    heavy: { fontFamily: 'System', fontWeight: '900' },
  },
};

// One gate for every push-tap path (cold-start replay + response listener).
const pushTapGate = createPushTapGate(AsyncStorage);

// ============================================================
// Main Tab Navigator
// ============================================================

function MainTabs({ gateway, notifications }) {
  useTheme(); // a theme or background change repaints every screen
  return (
    <DockLane>
    <Tab.Navigator
      // Cold start always lands on Chat (src/navigation/launch-routing.js).
      initialRouteName={DEFAULT_TAB}
      // FloatingDock replaces the built-in tab bar entirely
      tabBar={(props) => <FloatingDock {...props} />}
      screenLayout={tabScreenLayout}
      screenOptions={(screen) => ({
        // FloatingDock is the tab bar (custom `tabBar`, so no tabBarStyle here:
        // FloatingDock reads tabBarStyle.display === 'none' as "this screen is
        // immersive" — e.g. the Knowledge Graph in landscape — and a global
        // default of 'none' hid the dock on every tab).
        // Scenes are inset past the landscape side rail and the notch by
        // tabScreenLayout; each screen leaves useDockSpace().bottom under its
        // scrolling content.
        ...navHeaderOptions,
        sceneStyle: tabSceneStyle(screen),
      })}
    >
      {/* Chat renders its own header (chats drawer, agent switcher, new chat)
          and manages its own keyboard / composer layout. */}
      <Tab.Screen
        name="Chat"
        options={{ title: 'Chat', headerShown: false }}
      >
        {(props) => <ChatScreen {...props} gateway={gateway} />}
      </Tab.Screen>

      <Tab.Screen name="Agents" options={{ title: 'Agents', headerTitle: 'Agents' }}>
        {(props) => <AgentsScreen {...props} gateway={gateway} />}
      </Tab.Screen>

      {/* Dock voice button (the gold ∞). Route name kept as 'VoiceCall' so saved
          dock layouts still find it. Tapping it opens the InfiniBot call page
          over the current tab. */}
      <Tab.Screen
        name="VoiceCall"
        options={{ title: 'Voice', headerTitle: 'Voice', headerShown: false }}
        listeners={({ navigation }) => ({
          tabPress: (e) => {
            e.preventDefault();
            openVoice(navigation);
          },
        })}
      >
        {() => null}
      </Tab.Screen>

      {/* Route name kept as 'Board' so links and pushes still find it. */}
      <Tab.Screen name="Board" options={{ title: 'Tasks', headerTitle: 'Tasks' }}>
        {(props) => <KanbanScreen {...props} gateway={gateway} />}
      </Tab.Screen>

      <Tab.Screen
        name="More"
        options={{ title: 'More', headerTitle: 'More' }}
      >
        {(props) => <MoreScreen {...props} gateway={gateway} notifications={notifications} />}
      </Tab.Screen>

      {/* Not in the dock by default (see DOCK_DEFAULT in FloatingDock): opened
          from More, and can be added to the dock by long-pressing it. */}
      <Tab.Screen
        name="Business"
        options={{ title: 'Business', headerShown: false }}
      >
        {(props) => <BusinessStackScreen {...props} gateway={gateway} />}
      </Tab.Screen>
    </Tab.Navigator>
    </DockLane>
  );
}

// ============================================================
// Root Navigator (Tabs + Modals)
// ============================================================

function RootNavigator({ gateway, notifications, onAddConnection, onEditConnection }) {
  useTheme(); // a theme or background change repaints every screen
  return (
    <Stack.Navigator initialRouteName="MainTabs" screenLayout={stackLayout} screenOptions={{ headerShown: false, contentStyle: SCREEN_BG }}>
      <Stack.Screen name="MainTabs">
        {(props) => <MainTabs {...props} gateway={gateway} notifications={notifications} />}
      </Stack.Screen>

      {/* Modal Screens */}
      <Stack.Group screenOptions={{ presentation: 'modal', headerShown: true, ...navHeaderOptions, headerTransparent: true }}>
        <Stack.Screen
          name="TerminalsModal"
          options={{
            headerTitle: 'Terminals',
            headerShown: false,
            gestureEnabled: false,
            fullScreenGestureEnabled: false,
          }}
        >
          {(props) => <TerminalsScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="FederationDirectoryModal" options={{ headerTitle: 'Federation Directory', headerShown: false }}>
          {(props) => <FederationDirectoryScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="NeuralMeshModal" options={{ headerTitle: 'Agent Mesh', headerShown: false, presentation: 'fullScreenModal' }}>
          {(props) => <NeuralMeshScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="GridModal" options={{ headerShown: false, presentation: 'fullScreenModal' }}>
          {(props) => <GridScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        {/* "Full InfiniBot": the in-app browser on the real web app — every
            page that is not a core page. Params: { path, title }. */}
        <Stack.Screen name="WebSurfaceModal" options={{ headerShown: false, presentation: 'fullScreenModal' }}>
          {(props) => <WebSurfaceScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        {/* The InfiniBot call page: the character face, local voice calls,
            quick voice capture (notes / ideas / tasks / projects / logs). */}
        <Stack.Screen name="InfiniCallModal" options={{ headerShown: false, presentation: 'fullScreenModal', gestureEnabled: false }}>
          {(props) => <InfiniCallScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="MeshGamificationModal" options={{ headerTitle: 'Mesh Progression' }}>
          {(props) => <MeshGamificationScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="AgentsModal" options={{ headerTitle: 'Agents' }}>
          {(props) => <AgentsScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="CronModal" options={{ headerTitle: 'Scheduled' }}>
          {(props) => <CronScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="WorkflowsModal" options={{ headerTitle: 'Workflows', headerShown: false }}>
          {(props) => <WorkflowsScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="MemoryModal" options={{ headerTitle: 'Memory', headerShown: false }}>
          {(props) => <MemoryScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        {/* Native knowledge graph (same graph.global.snapshot data as the web
            /knowledge-graph), opened from Memory. Own header + gesture root. */}
        <Stack.Screen name="KnowledgeGraphModal" options={{ headerShown: false, presentation: 'fullScreenModal', gestureEnabled: false }}>
          {(props) => <KnowledgeGraphScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="ScheduleModal" options={{ headerShown: false }}>
          {(props) => <ScheduleScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="GlassesModal" options={{ headerShown: false }}>
          {(props) => <GlassesScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="VideoModal" options={{ headerTitle: 'Video' }}>
          {(props) => <VideoScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="ActivityModal" options={{ headerShown: false }}>
          {(props) => <TaskActivityScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="AutonomyModal" options={{ headerTitle: 'Autonomy', headerShown: false }}>
          {(props) => <AutonomyStackScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="SettingsModal" options={{ headerTitle: 'Settings' }}>
          {(props) => <SettingsScreen {...props} gateway={gateway} notifications={notifications} />}
        </Stack.Screen>
        <Stack.Screen name="HardwareModal" options={{ headerTitle: 'Hardware', headerShown: false }}>
          {(props) => <HardwareScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="CampaignsModal" options={{ headerTitle: 'Campaigns', headerShown: false }}>
          {(props) => <CampaignsScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="DisciplineModal" options={{ headerTitle: 'Discipline', headerShown: false }}>
          {(props) => <DisciplineStackScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="NotificationsModal" options={{ headerTitle: 'Notifications', headerShown: false }}>
          {(props) => <NotificationsCenterScreen {...props} gateway={gateway} notifications={notifications} />}
        </Stack.Screen>
        {/* A tapped alert opens in its own full-screen sheet with its own
            opaque background; closing it returns to Chat. */}
        <Stack.Screen name="NotificationDetailModal" options={{ headerTitle: 'Alert', headerShown: false, presentation: 'fullScreenModal' }}>
          {(props) => <NotificationDetailScreen {...props} gateway={gateway} pushToken={notifications?.expoPushToken} />}
        </Stack.Screen>
        <Stack.Screen name="NotificationsPrefsModal" options={{ headerTitle: 'Notification Preferences', headerShown: false }}>
          {(props) => <NotificationsPreferencesScreen {...props} gateway={gateway} pushToken={notifications?.expoPushToken} />}
        </Stack.Screen>
        <Stack.Screen name="CreditsModal" options={{ headerTitle: 'Credits & Usage' }}>
          {(props) => <CreditsScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="ReportsModal" options={{ headerTitle: 'Reports', headerShown: false }}>
          {(props) => <ReportsScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="OversightModal" options={{ headerTitle: 'Oversight', headerShown: false }}>
          {(props) => <OversightScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        {/* Native pages that replaced WebSurface routes (group B). */}
        <Stack.Screen name="WorkspaceModal" options={{ headerShown: false }}>
          {(props) => <WorkspaceScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="AgencyDailyModal" options={{ headerShown: false }}>
          {(props) => <AgencyDailyScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="AgencyOperationsModal" options={{ headerShown: false }}>
          {(props) => <AgencyOperationsScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="AgencyTopologyModal" options={{ headerShown: false }}>
          {(props) => <AgencyTopologyScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="ProductCatalogModal" options={{ headerShown: false }}>
          {(props) => <ProductCatalogScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="WhiteboardModal" options={{ headerShown: false, presentation: 'fullScreenModal' }}>
          {(props) => <WhiteboardScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="PluginsModal" options={{ headerShown: false }}>
          {(props) => <PluginsScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="ApprovalsModal" options={{ headerShown: false }}>
          {(props) => <ApprovalsScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="ConnectionsModal" options={{ headerShown: false }}>
          {(props) => <ConnectionsScreen {...props} gateway={gateway} onAddConnection={onAddConnection} onEditConnection={onEditConnection} />}
        </Stack.Screen>
        <Stack.Screen name="ContentModal" options={{ headerTitle: 'Content Studio', headerShown: false }}>
          {(props) => <ContentPagesScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="ScriptEditorModal" options={{ headerShown: false }}>
          {(props) => <ScriptEditorScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="ContentGenerationModal" options={{ headerShown: false }}>
          {(props) => <ContentGenerationScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="ContentIntelModal" options={{ headerShown: false }}>
          {(props) => <ContentIntelScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="CMOChatModal" options={{ headerShown: false }}>
          {(props) => <CMOChatScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="TrendsModal" options={{ headerShown: false }}>
          {(props) => <TrendsScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="GrowthModal" options={{ headerShown: false }}>
          {(props) => <GrowthScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        {/* Native group-A pages: Learn, Inbox, Channels, Documents, Vault, Goals & Phases. */}
        <Stack.Screen name="LearnModal" options={{ headerShown: false }}>
          {(props) => <LearnScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="InboxModal" options={{ headerShown: false }}>
          {(props) => <InboxScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="CommsModal" options={{ headerShown: false }}>
          {(props) => <CommsScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="DocumentsModal" options={{ headerShown: false }}>
          {(props) => <DocumentsScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="VaultModal" options={{ headerShown: false }}>
          {(props) => <VaultScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="FilesModal" options={{ headerShown: false }}>
          {(props) => <FilesScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="SecureFilesModal" options={{ headerShown: false, gestureEnabled: true }}>
          {(props) => <SecureFilesScreen {...props} gateway={gateway} />}
        </Stack.Screen>
        <Stack.Screen name="GoalsModal" options={{ headerShown: false }}>
          {(props) => <GoalsPhasesScreen {...props} gateway={gateway} />}
        </Stack.Screen>
      </Stack.Group>
    </Stack.Navigator>
  );
}

/**
 * "Push notifications are off" strip above the app. It takes the top safe-area
 * inset itself (so it never sits under the status bar / notch) and hands the
 * screens below a zero top inset, so their headers do not pad twice.
 */
function PushBannerLayout({ visible, onDismiss, onHeight, children }) {
  const insets = useSafeAreaInsets();
  const below = useMemo(() => ({ ...insets, top: 0 }), [insets]);
  // Same tree shape whether or not the strip shows, so dismissing it never
  // remounts the navigator.
  return (
    <View style={{ flex: 1 }}>
      {visible ? (
        <>
          <View
            style={[pushStyles.banner, { paddingTop: insets.top, paddingLeft: insets.left + 16, paddingRight: insets.right + 6 }]}
            onLayout={(e) => onHeight?.(e.nativeEvent.layout.height)}
          >
            {/* Above every screen, so it brings the page behind it, like a screen does. */}
            <ScreenBackdrop />
            <BarGlass />
            <TouchableOpacity
              style={pushStyles.bannerMain}
              onPress={() => openSystemNotificationSettings()}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityLabel="Push notifications are off. Open system settings"
            >
              <Ionicons name="notifications-off" size={16} color={COLORS.primary} />
              <Text style={pushStyles.bannerText}>Notifications are off. Tap to turn them on.</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={onDismiss} style={pushStyles.bannerClose} accessibilityRole="button" accessibilityLabel="Dismiss">
              <Ionicons name="close" size={16} color={COLORS.primary} />
            </TouchableOpacity>
          </View>
        </>
      ) : null}
      <SafeAreaInsetsContext.Provider value={visible ? below : insets}>{children}</SafeAreaInsetsContext.Provider>
    </View>
  );
}

const pushStyles = themedStyles(() => ({
  bannerMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  bannerClose: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    overflow: 'hidden',
  },
  bannerText: {
    flex: 1,
    fontSize: 13,
    color: COLORS.text,
  },
}));

// ============================================================
// Main App
// ============================================================

export default function App() {
  // Clerk (InfiniBot Cloud sign-in) must wrap everything, including the
  // first-run connection chooser. No-op in builds without a cloud config.
  return (
    <CloudAuthProvider>
      <AppShell />
    </CloudAuthProvider>
  );
}

/**
 * The `gateway` object every screen receives.
 *
 * useGateway() returns a new object on every render, and dozens of hooks use
 * `gateway` as an effect / callback dependency — so each root re-render (a
 * streamed chat token, a notification, …) re-created their loaders and
 * re-fetched. One screen turned that into an endless request loop.
 *
 * This hands out ONE object per connection status. Its fields are getters over
 * the latest values, so reads are always current (and `{...gateway}` copies
 * current values), but its identity only changes when the socket connects or
 * drops — the one moment screens are meant to reload.
 */
function useStableGateway(live) {
  const ref = useRef(live);
  ref.current = live;
  return useMemo(() => {
    const out = {};
    for (const key of Object.keys(ref.current)) {
      Object.defineProperty(out, key, { enumerable: true, get: () => ref.current[key] });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live.status]);
}

/** Dark clock and battery icons on the light theme. */
function ThemeStatusBar() {
  const { colors } = useTheme();
  return <StatusBar style={colors.isLight ? 'dark' : 'light'} />;
}

function AppShell() {
  // null = still loading profiles; false = no active connection → chooser.
  const [isAuthenticated, setIsAuthenticated] = useState(null);
  const [activeProfileKey, setActiveProfileKey] = useState(null);
  const [chooser, setChooser] = useState({ open: false, pairing: null });
  // Web export: the connection derived from the page origin / build env (prefills the chooser).
  const [webSuggestion, setWebSuggestion] = useState(null);
  const [navReady, setNavReady] = useState(false);
  // The navigator unmounts while the chooser is up; wait for onReady again.
  useEffect(() => { if (chooser.open) setNavReady(false); }, [chooser.open]);
  const [pushDenied, setPushDenied] = useState(false);
  const [pushStripH, setPushStripH] = useState(0);
  const [inAppItems, setInAppItems] = useState([]);
  const { fontsLoaded } = useFonts();
  const liveGateway = useGateway();
  // The chat model (same sessions as the web chat) lives at the root so it
  // keeps receiving live events while other tabs are open.
  const chat = useChatSync(liveGateway);
  // "Open this session" from anywhere (mesh, agent sheet, alerts) lands in Chat.
  const gateway = useStableGateway({ ...liveGateway, chat, switchSession: chat.openSession });
  const navigationRef = useRef(null);

  // plugins.list → dynamic More/Launchpad sections; refetched on every
  // (re)connect, cached per gateway for cold-start deep links.
  usePluginSync(gateway, activeProfileKey);
  // Full-app translation: catalog from the connected gateway + its language preference.
  useEffect(() => {
    if (liveGateway.status !== 'connected') return;
    let alive = true;
    (async () => {
      const p = await getActiveProfile();
      const headers = await activeAuthHeaders().catch(() => ({}));
      if (!alive || !p?.gatewayUrl) return;
      await configureI18nGateway({ origin: httpOriginFromWs(p.gatewayUrl), headers, sendReq: liveGateway.sendReq });
    })();
    return () => { alive = false; };
  }, [liveGateway.status, activeProfileKey]);
  // Live browser panels in chat need the gateway's event stream (frames).
  useBrowserPanelGateway(gateway);

  const handleInAppNotify = useCallback((item) => {
    setInAppItems((prev) => [...prev, item]);
  }, []);

  useEffect(() => {
    checkExistingAuth();
    // Switching / removing a profile (Connections screen) re-evaluates auth.
    return subscribeProfiles(async () => {
      const p = await getActiveProfile();
      if (!p) gatewayRef.current?.disconnect?.();
      // Cloud sign-in is still finding the workspace: its page shows the progress.
      if (p?.kind === 'cloud' && !p.gatewayUrl) return;
      setActiveProfileKey(p ? `${p.id}|${p.gatewayUrl}` : null);
      setIsAuthenticated(Boolean(p));
    });
  }, []);

  // Connect when there is no socket — but never bypass a scheduled backoff
  // retry, and never retry a credential the gateway rejected (the banner asks
  // the user to fix it instead of hammering the gateway once a second).
  useEffect(() => {
    if (isAuthenticated && liveGateway.status === 'disconnected' && !liveGateway.reconnectPending && !liveGateway.authFailure) {
      gateway.connect();
    }
  }, [isAuthenticated, liveGateway.status, liveGateway.reconnectPending, liveGateway.authFailure]);

  // The saved profile failed auth and this build carries credentials for the
  // same host (EXPO_PUBLIC_GATEWAY_URL/_TOKEN) → offer them in one tap.
  const [credentialOffer, setCredentialOffer] = useState(null);
  useEffect(() => {
    let alive = true;
    if (!liveGateway.authFailure) { setCredentialOffer(null); return undefined; }
    getActiveProfile().then((p) => {
      if (!alive) return;
      setCredentialOffer(buildCredentialOffer({
        profile: p, failure: liveGateway.authFailure, bakedUrl: bakedGatewayUrl(), bakedSecret: bakedGatewaySecret(),
      }));
    });
    return () => { alive = false; };
  }, [liveGateway.authFailure]);

  const applyBuildCredentials = useCallback(async () => {
    if (!credentialOffer) return { ok: false };
    const res = await probeGateway(credentialOffer.gatewayUrl, buildConnectAuth(credentialOffer));
    if (!res.ok) return res;
    await saveAndActivateProfile(credentialOffer);
    gateway.connect();
    return res;
  }, [credentialOffer, gateway]);

  const editActiveConnection = useCallback(async () => {
    const p = await getActiveProfile();
    setChooser({ open: true, pairing: null, edit: p || null, failure: liveGateway.authFailure || null });
  }, [liveGateway.authFailure]);

  // Register for push notifications once authenticated
  useEffect(() => {
    if (!isAuthenticated) return;
    registerForPushNotificationsAsync().then((token) => {
      if (token === null) {
        // null means simulator OR permission denied — check which
        import('expo-notifications').then(({ getPermissionsAsync }) =>
          getPermissionsAsync().then(({ status }) => {
            if (status === 'denied') setPushDenied(true);
          }),
        );
      }
    });
  }, [isAuthenticated, activeProfileKey]);

  const checkExistingAuth = async () => {
    // Initialize Notion API key
    try {
      const notionKey = await getNotionApiKey();
      if (notionKey) {
        setNotionServiceApiKey(notionKey);
      }
    } catch (err) {
      console.log('Failed to load Notion API key:', err);
    }

    // A saved connection profile (or a migrated legacy gateway URL) skips the
    // chooser; a fresh install lands on it.
    await loadProfiles();
    let p = await getActiveProfile();
    if (!p && Platform.OS === 'web') p = await autoConnectWeb();
    setActiveProfileKey(p ? `${p.id}|${p.gatewayUrl}` : null);
    setIsAuthenticated(Boolean(p));
  };

  // First open of the web export: when the gateway serves this page, connect
  // to the page's own origin (wss on https / Tailscale Serve), reusing the
  // control UI's saved password/token on this origin. Otherwise prefill the
  // chooser with what we know (origin or EXPO_PUBLIC_GATEWAY_URL).
  const autoConnectWeb = async () => {
    let suggestion = null;
    try {
      suggestion = suggestWebConnection({
        location: typeof window !== 'undefined' ? window.location : null,
        storage: typeof window !== 'undefined' ? window.localStorage : null,
        bakedUrl: bakedGatewayUrl(),
      });
    } catch {
      return null;
    }
    if (!suggestion?.gatewayUrl) return null;
    if (suggestion.secret) {
      const profile = makeSelfHostedProfile({
        gatewayUrl: suggestion.gatewayUrl,
        secret: suggestion.secret,
        authMode: suggestion.authMode,
        label: 'This gateway',
      });
      const res = await probeGateway(profile.gatewayUrl, buildConnectAuth(profile));
      if (res.ok) {
        await saveAndActivateProfile(profile);
        return profile;
      }
      setWebSuggestion({ ...suggestion, secret: '', error: res.error });
      return null;
    }
    setWebSuggestion(suggestion);
    return null;
  };

  const handleConnected = useCallback(async () => {
    const p = await getActiveProfile();
    setActiveProfileKey(p ? `${p.id}|${p.gatewayUrl}` : null);
    setChooser({ open: false, pairing: null });
    setIsAuthenticated(true);
    gateway.connect();
  }, [gateway]);

  // ── Deep links ────────────────────────────────────────────────────────
  // Every entry point (OS link cold/warm, push tap, banner, detail screen)
  // funnels into openDeepLink(); this is the one place that routes it.
  const gatewayRef = useRef(gateway);
  gatewayRef.current = gateway;
  const pendingPluginLinkRef = useRef(null);

  const routeDeepLink = useCallback((link) => {
    const nav = navigationRef.current;
    const target = resolveDestination(link, { plugins: getPluginList() });
    if (target.connect) {
      setChooser({ open: true, pairing: target.connect });
      return;
    }
    if (target.pending) {
      // A plugin page this app renders natively opens straight away — its
      // screen's PluginGate shows "turned off" if the list says so later.
      const native = target.page && NATIVE_PLUGIN_PAGES[target.page];
      if (native) {
        navigateToScreen(nav, { ...native, title: target.pluginId }, { gateway: gatewayRef.current });
        return;
      }
      // Plugin page before plugins.list is known (cold start): wait for it,
      // but never longer than 8s — then fall back to the plugin's web route.
      pendingPluginLinkRef.current = link;
      setTimeout(() => {
        if (pendingPluginLinkRef.current !== link) return;
        pendingPluginLinkRef.current = null;
        navigateToScreen(navigationRef.current, { webPath: `/${target.pluginId}${target.page ? `?section=${encodeURIComponent(target.page)}` : ''}`, title: target.pluginId }, {});
      }, 8000);
      return;
    }
    if (target.unknown) {
      // An unrecognised link lands on Chat — never on the Alerts list.
      console.log('[deep-link] unhandled', link, target.reason);
      const home = fallbackRouteForUnknownLink();
      nav?.navigate(home.name, home.params, { pop: true });
      return;
    }
    navigateToScreen(nav, target, {
      gateway: gatewayRef.current,
      switchSession: (sk) => gatewayRef.current?.switchSession?.(sk),
    });
  }, []);

  // Expo-web preview hook: lets a headless harness (docs/mobile/SURFACE_AUDIT.md)
  // open any catalogue entry or route without tapping through the UI.
  useEffect(() => {
    if (Platform.OS !== 'web') return undefined;
    const entries = () => [...flattenScreens(), ...APP_UTILITIES];
    globalThis.__infinibotNav = {
      entries,
      open: (key) => navigateToScreen(
        navigationRef.current,
        entries().find((e) => e.key === key),
        { gateway: gatewayRef.current, switchSession: (sk) => gatewayRef.current?.switchSession?.(sk) },
      ),
      navigate: (name, params) => navigationRef.current?.navigate(name, params, { pop: true }),
      home: () => navigationRef.current?.navigate('MainTabs', { screen: 'Chat' }, { pop: true }),
      link: (url) => openDeepLink(url),
      // Same path as a push / banner tap: opens that alert's own sheet.
      alert: (a) => openAlert({ ...a, returnTo: 'chat' }),
      status: () => gatewayRef.current?.status,
    };
    return () => { delete globalThis.__infinibotNav; };
  }, []);

  // A tapped alert (push or in-app banner) opens its own sheet. Queued like
  // deep links until the navigator is ready.
  useEffect(() => {
    if (!navReady) return undefined;
    setAlertHandler((alert) => {
      const r = routeForAlertTap(alert);
      navigationRef.current?.navigate(r.name, {
        ...r.params,
        gateway: gatewayRef.current,
        returnTo: alert?.returnTo || 'chat',
      });
    });
    return () => setAlertHandler(null);
  }, [navReady]);

  // Replay a pending plugin link as soon as the plugin list arrives.
  useEffect(() => subscribePlugins((st) => {
    const link = pendingPluginLinkRef.current;
    if (link && st.list) {
      pendingPluginLinkRef.current = null;
      routeDeepLink(link);
    }
  }), [routeDeepLink]);

  // The dispatcher queues links until the navigator is mounted and we are
  // connected to a gateway; `connect` links are handled even before that.
  useEffect(() => {
    if (navReady && isAuthenticated) {
      setDeepLinkHandler(routeDeepLink);
      return () => setDeepLinkHandler(null);
    }
    setDeepLinkHandler((link) => {
      const t = resolveDeepLink(link);
      if (t.connect) setChooser({ open: true, pairing: t.connect });
      else setTimeout(() => openDeepLink(link), 400); // re-queue until ready
    });
    return () => setDeepLinkHandler(null);
  }, [navReady, isAuthenticated, routeDeepLink]);

  // OS-level links: infinibot://… and https://<host>/m/… (App Links).
  useEffect(() => {
    Linking.getInitialURL().then((url) => {
      // Expo web: the "initial URL" is just the address the app was loaded from.
      // Only its /m/<route> form is a deep link — anything else (/, ?query)
      // used to open a blank web-page host on boot.
      // Native: Expo Go / dev-client launch URLs and bare infinibot:// are
      // not links either — they used to resolve "unknown" → the Alerts list.
      const link = launchLinkFromUrl(url, { platform: Platform.OS, plugins: getPluginList() });
      if (link) openDeepLink(link);
    }).catch(() => {});
    const sub = Linking.addEventListener('url', ({ url }) => openDeepLink(url));
    // Cold start from a push tap: the response listener is not attached yet
    // when the OS delivers it, so read the last response once.
    // getLastNotificationResponseAsync() returns the last push EVER tapped,
    // on every launch — the gate makes sure only a new tap opens its alert.
    ExpoNotifications.getLastNotificationResponseAsync?.()
      .then(async (resp) => {
        if (!resp || !(await pushTapGate.shouldHandle(resp))) return;
        openAlert({ ...alertFromPushResponse(resp), returnTo: 'chat' });
        try { ExpoNotifications.clearLastNotificationResponseAsync?.(); } catch {}
      })
      .catch(() => {});
    return () => sub.remove();
  }, []);

  // Notification handlers
  const handleNotificationReceived = useCallback((notification) => {
    console.log('Notification received:', notification.request.content);
  }, []);

  // Warm push tap (useNotifications owns the single response listener). The
  // tapped alert opens in its own sheet; its "Open" button follows the link.
  const handleNotificationTapped = useCallback(async (data, response) => {
    if (response && !(await pushTapGate.shouldHandle(response))) return;
    const alert = response ? alertFromPushResponse(response) : { ...data, data: data || {} };
    if (!alert.deepLink) {
      const link = deepLinkFromNotificationData(data);
      if (link) alert.deepLink = link;
    }
    openAlert({ ...alert, returnTo: 'chat' });
  }, []);

  // Approve / Deny / Reply buttons on approval pushes, the offline decision
  // queue and clearing settled approvals from the tray.
  useApprovalPush(gateway, (id, outcome) => {
    handleInAppNotify({
      kind: 'approval',
      category: 'approval',
      title: outcome.kind === 'ok' ? outcome.text : 'Approval',
      body: outcome.kind === 'ok' ? 'Your decision was sent to every surface.' : outcome.text,
      severity: outcome.kind === 'ok' ? 'success' : outcome.kind === 'queued' ? 'info' : 'warn',
      deepLink: `infinibot://approvals/${encodeURIComponent(id)}`,
      ts: Date.now(),
    });
  });

  const notifications = useNotifications({
    sendToGateway: gateway.sendReq,
    subscribeEvent: gateway.subscribeEvent,
    onNotificationReceived: handleNotificationReceived,
    onNotificationTapped: handleNotificationTapped,
    onInAppNotify: handleInAppNotify,
  });

  // Font loading or initial auth check
  if (!fontsLoaded || isAuthenticated === null) {
    return (
      <SafeAreaProvider>
        <ThemeProvider gateway={gateway}>
          <ConnectStage busy testID="launch" />
        </ThemeProvider>
        <StatusBar style="light" />
      </SafeAreaProvider>
    );
  }

  // No connection yet (first run), or adding / pairing a new one.
  if (!isAuthenticated || chooser.open) {
    return (
      <SafeAreaProvider>
        <ThemeProvider gateway={gateway}>
          <ConnectionChooserScreen
            onConnected={handleConnected}
            onCancel={isAuthenticated ? () => setChooser({ open: false, pairing: null }) : undefined}
            onDeleted={() => setChooser({ open: false, pairing: null })}
            initialPairing={chooser.pairing}
            editProfile={chooser.edit || null}
            authFailure={chooser.failure || null}
            initialSuggestion={chooser.pairing || chooser.edit ? null : webSuggestion}
          />
          <ThemeStatusBar />
        </ThemeProvider>
      </SafeAreaProvider>
    );
  }

  // Main app — ThemeProvider brings the account's palette, background photo
  // and glass settings; each screen draws the page itself (ScreenFrame).
  return (
    <SafeAreaProvider>
      <ThemeProvider gateway={gateway}>
        <AmbientBackground>
          <PushBannerLayout visible={pushDenied} onDismiss={() => setPushDenied(false)} onHeight={setPushStripH}>
            <NavigationContainer theme={navTheme} ref={navigationRef} onReady={() => setNavReady(true)}>
              <RootNavigator gateway={gateway} notifications={notifications} onAddConnection={() => setChooser({ open: true })}
                onEditConnection={(p) => setChooser({ open: true, pairing: null, edit: p, failure: null })} />
            </NavigationContainer>
          </PushBannerLayout>
          <ConnectionBanner
            status={liveGateway.status}
            lastError={liveGateway.lastError}
            authFailure={liveGateway.authFailure}
            credentialOffer={credentialOffer}
            onUseBuildCredentials={applyBuildCredentials}
            onEdit={editActiveConnection}
            onRetry={() => gateway.connect()}
            onChange={() => setChooser({ open: true, pairing: null })}
            topOffset={pushDenied ? pushStripH : 0}
          />
          <NotificationBanner
            gateway={gateway}
            navigationRef={navigationRef}
            extraItems={inAppItems}
            onExtraItemsConsumed={() => setInAppItems([])}
            topOffset={pushDenied ? pushStripH : 0}
          />
          {/* Search-centric page switcher. Mounted at the root so it can
              overlay any route and drive the root navigator directly. */}
          <Launchpad
            navigationRef={navigationRef}
            gateway={gateway}
            notifications={notifications}
          />
          <FederationTransferDrawer gateway={gateway} />
          {/* Agent → user prompts (secret / question / approval) from any
              backend — API agents and every CLI brain — on every screen. */}
          <AgentPromptHost gateway={gateway} />
        </AmbientBackground>
        <ThemeStatusBar />
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
