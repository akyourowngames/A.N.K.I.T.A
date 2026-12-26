import type { COMPUTER_USE_CHANGED } from './computer-use.mjs';
import type { CHATGPT_CONNECTION_CHANGED, ChatGptConnectionState } from './chatgpt-browser.mjs';
import type { VoiceState } from './voice.mjs';
export type { VoiceState, VoiceStatus } from './voice.mjs';

export type PermissionMode = 'ask' | 'auto' | 'full';

export type Teammate = {
  id: string; name: string; color: string; emoji: string; persona: string;
  projectId: string | null; model: string | null; permissionMode?: PermissionMode | null;
  createdAt: string; updatedAt: string;
  lastMessage: string; lastMessageAt: string | null;
};

export type Model = { id: string; name?: string; vendor?: string; context?: number; tools?: boolean };
export type DesktopSkill = { name: string; description: string; suggestedTools: string; body: string; enabled: boolean };
export type DesktopSkillError = { name: string; error: string };
export type StartupProfileSegment = { text: string; stale: boolean };
export type AssistantTask = { id: string; ownerId: string; goal: string; status: string; updatedAt: number; reply: string; error: string | null;
  steps: { id: string; tool: string; phase: string; result: string; mutation: boolean }[];
  checklist: { id: string; content: string; status: string }[] };
export type AssistantRoutine = { id: string; ownerId: string; name: string; template: string; revision: number; sourceTaskId: string;
  sourceEvidence: { at: number; tools: string[] }; parameters: { name: string; label: string; defaultValue: string | null }[] };
export type AssistantToday = { at: number; timeZone: string; unfinished: AssistantTask[]; recent: AssistantTask[]; upcoming: Routine[];
  memories: PersonalMemory[]; routines: AssistantRoutine[];
  commitments: { id: string; text: string; projectId: string; projectName: string }[];
  pending: { runId: string; routineId: string; name: string; status: string; at: string }[]; briefing: string;
  externalSources: { status: string; notice: string } };
export type PersonalMemory = { id: string; text: string; kind: string; always: boolean; updatedAt: string; confidence: number; source: unknown; conflictsWith: string[] };
export type DesktopPreferences = {
  hasSarvamKey?: boolean; hasBasetenKey?: boolean; hasVoiceApiKey?: boolean; micDevice?: string; voiceOutputDevice?: string;
  voiceProvider?: string; voiceApiBase?: string; voiceModel?: string;
  secretScrubbing?: boolean; secretWarningSeen?: boolean;
  providerNotice?: string | null;
  provider: string; model: string; customApiBase: string; appearance: 'graphite' | 'mono' | 'slate';
  contextWindow: number; maxTokens: number;
  contextCompaction?: boolean;
  permissionMode: PermissionMode; permissionModeConfirmedAt: number | null;
  voiceWakeWord?: boolean; voiceStopWord?: boolean; voiceIdleMs?: number; voiceStandbyMs?: number; voiceFollowUpMs?: number;
  imageApiBase: string; imageModel: string;
  username: string; timeZone: string; profileSetupDone: boolean;
  hasCustomApiKey: boolean; hasGroqKey: boolean; hasKiloKey: boolean; hasComposioKey: boolean;
  hasImageApiKey: boolean; hasUnsplashAccessKey: boolean; hasPixabayApiKey: boolean;
};
export type DesktopSettingsUpdate = Partial<Pick<DesktopPreferences, 'provider' | 'model' | 'customApiBase' | 'appearance' | 'contextWindow' | 'maxTokens' | 'contextCompaction' | 'permissionMode' | 'permissionModeConfirmedAt' | 'imageApiBase' | 'imageModel' | 'username' | 'timeZone' | 'profileSetupDone' | 'voiceProvider' | 'voiceApiBase' | 'voiceModel' | 'voiceWakeWord' | 'voiceStopWord' | 'voiceIdleMs' | 'voiceStandbyMs' | 'voiceFollowUpMs'>> & {
  secretScrubbing?: boolean; secretWarningSeen?: boolean;
  customApiKey?: string; groqApiKey?: string; kiloApiKey?: string; composioApiKey?: string;
  sarvamApiKey?: string; basetenApiKey?: string; voiceApiKey?: string; micDevice?: string; voiceOutputDevice?: string;
  imageApiKey?: string; unsplashAccessKey?: string; pixabayApiKey?: string;
};
export type DesktopSettingsResult = {
  preferences: DesktopPreferences;
  settings: { username: string; provider: string; model: string; tools: string[] };
  models: Model[];
};
export type ChannelStatus = { running: boolean; account: string | null; error: string | null };
export type ChannelField = {
  kind: 'string' | 'secret' | 'bool' | 'list' | 'enum' | 'int' | 'float'; label?: string; help?: string;
  default?: string | boolean | number | null; values?: string[]; min?: number; max?: number; maxLength?: number;
  source?: string; section?: string; requiresCapability?: string;
};
export type ChannelManifest = { id: string; label: string; description?: string; docsUrl?: string; connect: string; required: string[]; capabilities: string[]; fields: Record<string, ChannelField> };
export type ChannelPreferences = { manifest: ChannelManifest; secrets: Record<string, boolean>; status: ChannelStatus; enabled: boolean; hasToken: boolean; teammateId: string | null; [field: string]: unknown };
export type ChannelsView = { channels: Record<string, ChannelPreferences>; doctor?: { ok: boolean; error: string | null; migrated: boolean; rollbackAvailable: boolean } };
export type ChannelUpdate = Record<string, string | boolean | number | null>;
export type PluginCard = { slug: string; label: string; blurb: string; noAuth: boolean; logo: string };
export type ProjectRecord = { at: string; text: string; ref?: string; source?: { kind?: string; at?: string; sessionId?: string; turnId?: string; surface?: string } | null; previousSource?: unknown };
export type Project = { id: string; name: string; summary: string; path: string; repo: string; client: string; conventions: string[]; status: string; archived: boolean; decisions: ProjectRecord[]; notes: ProjectRecord[]; todos: { id: string; at: string; text: string; done: boolean }[]; worklog: { at: string; text: string; source?: { kind?: string; sessionId?: string; turnId?: string } }[]; lastWorkAt: string | null; lastUsedAt: string | null };
export type ChangedFile = { path: string; status: string; untracked: boolean };
export type WorkspaceJob = { id: string; state: string; command: string; cwd: string; exit_code: number | null; started_at: string; output: string };
export type WorkspaceSnapshot = { root: string; cwd: string; files: ChangedFile[]; artifacts: { path: string; name: string }[]; jobs: WorkspaceJob[] };
export type WorkspaceDiff = { path: string; diff: string; untracked?: boolean; truncated?: boolean; message?: string };
export type PluginAccount = { id: string; alias: string; status: string };
export type PluginServicePolicy = { tier: number | null; policy: 'allow' | 'ask' | 'always' | 'deny' | null; label: string; source: 'your rule' | 'default'; readTier: number; writeTier: number };
export type PluginService = { connected: boolean; pending: boolean; status: string; accounts: PluginAccount[]; policy: PluginServicePolicy };
export type PluginsOverview = { mode: 'direct' | 'broker' | 'unavailable'; live: boolean; services: Record<string, PluginService>; cachedAt?: string };
export type PluginsCatalogPage = { cards: PluginCard[]; nextCursor: string | null };
export type McpEnvRequirement = { name: string; description: string; required: boolean; secret: boolean; hasDefault: boolean };
export type McpCandidate = { registryName: string; title: string; description: string; version: string; command: string; args: string[]; env: McpEnvRequirement[]; usable: boolean; reason: string };
export type McpSearchResult = { candidates: McpCandidate[] };
export type DesktopMcpServer = { id: string; name: string; command: string; args: string[]; envKeys: string[]; enabled: boolean; approved: boolean; connected: boolean; lastError: string | null; source: string | null; tools: string[]; manualStart: boolean };
export type DesktopMcpOverview = { servers: DesktopMcpServer[] };
export type DesktopMcpInstallResult = { record: DesktopMcpServer; missingEnv: string[] };
export type BrowserPlugin = { id: string; name: string; description: string; mode: 'isolated' | 'local'; enabled: boolean; ready: boolean; reason: string; allowedSites: string[]; blockedSites: string[]; headless?: boolean; connection?: 'profile' | 'port' | 'active' | 'extension'; port?: number; extension?: { paired: boolean; connected: boolean; paused: boolean } };
export type BrowserPluginsOverview = { isolated: BrowserPlugin; local: BrowserPlugin };
export type ComputerUseOverview = { supported: boolean; installed: boolean; connected: boolean; connecting: boolean; command: string; version: string; docsUrl: string; error: string | null; tools: string[]; pointerSupported: boolean; pointerEnabled: boolean };
export type BrowserSessionView = { mode: 'isolated' | 'local' | 'external' | null; status: string; step: string; tabs: { id: string; url: string; title: string; active: boolean }[]; screenshot: string | null; notice?: import('../../src/integrations/browser-errors.mjs').BrowserNotice | null; progress?: import('./browser-progress.mjs').BrowserProgress; backgrounded?: boolean; dialog?: import('../../tools/browser/dialogs.mjs').BrowserDialog };
export type SecureStoreRecord = { id: string; website: string; username: string; updatedAt: string; hasPassword: boolean };
export type SecureStoreRequest = { type: 'secure-store-request'; requestId: string; threadId: string; callId: string; website: string; username: string; canSave: boolean; message: string };
export type SecureStoreStatus = { type: 'secure-store-status'; threadId: string; callId: string; website: string; username: string; state: string; message: string };
export type RoutineAllow = { read: boolean; interact: boolean; login: boolean; sites: string[]; mode: 'isolated' | 'local' };
export type RoutineBudget = { maxRunsPerDay: number; maxTokensPerDay: number; maxMinutesPerDay: number };
export type JobReceipt = { runId: string; routineId: string; threadId: string; name: string; status: string; reason?: string | null; text: string; ownerMissing?: boolean; proof: { url: string | null; screenshot: string | null } | null; at: string; silent?: boolean; deliveryFailed?: boolean; failureStreak?: number };
export type Routine = { id: string; name: string; description?: string; kind?: 'routine' | 'heartbeat'; browserPolicy?: 'autonomous' | 'scoped'; executionPolicy?: 'complete' | 'bounded'; cron: string; cronLabel: string; prompt: string; threadId: string | null; deliveryThreadId: string | null; allow: RoutineAllow; budget: RoutineBudget; timeoutMs: number; headless: boolean; onNewRequest: 'pause-ask' | 'deny'; enabled: boolean; ownerMissing: boolean; pausedReason: string | null; nextRunAt: string | null; nextRunIn: number | null; timeZone: string; running: boolean; step: number; scope: string | null; needsApproval: boolean; lastStatus: string | null; lastReason?: string | null; lastSummary: string | null; lastReceipt?: JobReceipt; draft?: boolean; draftPatch?: Partial<Routine>; pendingApproval?: { requestId: string; runId: string; redactedDetail: string; expiresAt: string } | null; failureStreak?: number; pendingHeartbeatAt?: string | null; coalescedHeartbeats?: number };
export type ChatMessage =
  | { id: string; role: 'user' | 'assistant'; content: string; job?: JobReceipt; reasoning?: string; attachments?: { name: string; image?: boolean }[]; compacted?: boolean; automatic?: boolean; taskId?: string | null }
  | { id: string; role: 'tool'; callId: string; name: string; args: unknown; result: string; isError: boolean; startedAt?: number; endedAt?: number; hidden?: boolean };

export type PhonePairingState = 'starting' | 'ready' | 'offline' | 'unsupported' | 'error';
export type PhonePairingInvitation = { id: string; code: string; expiresAt: string; address: string; fingerprint: string; attemptsLeft: number };
export type PhonePairingInvitationResult = PhonePairingInvitation & { uri: string; qr: string; browserUrl: string; browserQr: string };
export type PhonePairingRequest = { requestId: string; deviceName: string; platform: string; createdAt: string; expiresAt: string };
export type PhonePairingActivity = {
  watching: { sessionId: string; lastPollAt: string | null }[];
  lastPollAt: string | null; lastActionAt: string | null;
  counters: { messages: number; approvals: number; stops: number; reads: number };
};
export type PhonePairingDevice = {
  id: string; name: string; platform: string; teammateId: string; teammateName: string;
  createdAt: string; lastSeenAt: string | null; online: boolean; activeRun: string | null;
  activity: PhonePairingActivity;
};
export type PhoneActivityEntry = {
  at: string; deviceId: string; deviceName: string;
  action: 'message' | 'approval' | 'stop' | 'watch' | 'read';
  sessionId: string | null; outcome: 'ok' | 'denied' | 'error';
};
export type PhonePairingSnapshot = {
  state: PhonePairingState; error: string | null; address: string | null; name: string; port: number | null;
  fingerprint: string | null; addresses: string[]; preferredAddress: string | null; running: boolean;
  browserUrl?: string | null;
  invitation: PhonePairingInvitation | null; pending: PhonePairingRequest[];
  devices: PhonePairingDevice[]; teammates: { id: string; name: string }[];
  activity?: PhoneActivityEntry[];
  push?: { enabled: boolean; registered: number };
};

export type SubagentUsage = { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number; estimated_cost?: number };
export type SubagentCall = { id: string; function?: { name?: string; arguments?: string } };
export type SubagentEvent = (
  | { type: 'subagent-queued'; threadId: string; turnId?: string | null; subagentId: string; parentCallId: string | null; subagentType: string; description: string; prompt?: string; depth?: number }
  | { type: 'subagent-message'; threadId: string; turnId?: string | null; subagentId: string; parentCallId: string | null; messageId: string; from: string; to: string; message: string; createdAt: string }
  | { type: 'subagent-start'; threadId: string; turnId?: string | null; subagentId: string; parentCallId: string | null; subagentType: string; description: string; prompt?: string; depth?: number }
  | { type: 'subagent-delta'; threadId: string; turnId?: string | null; subagentId: string; parentCallId: string | null; text: string }
  | { type: 'subagent-tool-call'; threadId: string; turnId?: string | null; subagentId: string; parentCallId: string | null; call: SubagentCall }
  | { type: 'subagent-tool-result'; threadId: string; turnId?: string | null; subagentId: string; parentCallId: string | null; call: SubagentCall; result: string }
  | { type: 'subagent-end'; threadId: string; turnId?: string | null; subagentId: string; parentCallId: string | null; subagentType?: string; description?: string; status: string; summary?: string; usage?: SubagentUsage | null; durationMs?: number; transcript?: string | null; toolsUsed?: string[]; depth?: number }
);

export type MenuCommand = 'new-teammate' | 'find' | 'toggle-sidebar' | 'settings' | 'about' | 'ask-window';

export type IslandAction = 'show-main' | 'tuck' | 'petit' | 'home' | 'home-expanded' | 'home-chat' | 'home-call' | 'focus-on' | 'focus-off';

export type UpdateEvent =
  | { type: 'checking'; manual?: boolean }
  | { type: 'available'; version?: string; releaseName?: string | null }
  | { type: 'progress'; percent: number }
  | { type: 'stalled'; percent: number; version?: string }
  | { type: 'downloaded'; version?: string; releaseName?: string | null }
  | { type: 'current' }
  | { type: 'unsupported' }
  | { type: 'error'; message: string };

export type BackgroundTask = {
  taskId: string; kind: 'subagent' | 'command'; threadId: string; parentCallId?: string | null;
  label: string; status: string; startedAt: number; endedAt: number | null; durationMs?: number;
  exit?: number | null; jobId?: string | null; transcript?: string | null; tail?: string;
  prompt?: string; workspacePath?: string | null; error?: string | null;
  background?: true; capped?: boolean;
};

export type EngineEvent = (
  | { type: 'assistant-task-changed'; threadId: string; taskId: string }
  | { type: 'assistant-knowledge-changed' }
  | { type: 'assistant-routines-changed' }
  | { type: 'voice-state'; state: VoiceState }
  | { type: 'voice-focus'; threadId: string | null; settings?: boolean }
  | { type: 'companion-capture-ready'; capture: CompanionCaptureItem }
  | { type: 'window-ask'; attachment: { name: string; image: boolean; data: string; preview?: string }; question: string; title?: string }
  | { type: 'secret-notice'; message: string }
  | { type: 'schedule-changed'; jobs: Routine[] }
  | { type: 'routine-draft'; threadId: string; routineId: string }
  | { type: 'routine-run-start' | 'routine-run-step' | 'routine-run-end' | 'routine-queued'; threadId: string; routineId: string; runId: string; scope?: string; step?: number; detail?: string; reason?: string; status?: string }
  // Authoritative refresh of the waiting-result list for one teammate.
  | { type: 'routine-delivery-state'; threadId: string; pending: { runId: string; routineId: string; name: string; status: string; at: string }[] }
  | ({ type: 'task-started' | 'task-end' } & BackgroundTask)
  | { type: 'task-queued'; threadId: string; taskId: string; kind: 'subagent' | 'command'; label: string }
  | { type: 'task-capped' | 'task-error'; threadId: string; taskId?: string; label?: string; message?: string }
  | ({ type: 'routine-result'; messageId: string; content: string } & JobReceipt)
  | { type: 'routine-failed'; threadId?: string; routineId: string; status: string; text?: string }
  | { type: 'routine-approval-ended'; requestId: string; routineId: string; threadId: string; outcome: string }
  | { type: 'scheduler-error' | 'scheduler-stopped'; message: string }
  | SecureStoreRequest | SecureStoreStatus
  | { type: 'secure-store-resolved'; requestId: string; threadId: string; callId: string }
  | { type: 'secure-store-changed' }
  | { type: 'status'; phase: string }
  | ({ type: 'settings-updated' } & DesktopSettingsResult)
  | { type: 'auth-device-code'; user_code: string; verification_uri: string }
  | { type: 'teammates-changed' | 'tools-changed'; connected?: string[] }
  | { type: 'projects-changed' }
  | { type: 'project-activity'; threadId: string; projectId: string; turnId?: string | null; written: number; audit?: { tools?: string[]; files?: string[]; changed?: boolean; termination?: string } | null }
  | { type: 'channels-updated'; channels: ChannelsView }
  | { type: 'phone-pairing-changed'; snapshot: PhonePairingSnapshot }
  | { type: 'phone-pairing-request'; requestId: string; deviceName: string; platform: string }
  | { type: 'call-state'; call: CallStateView; phoneFrame?: string; endedReason?: string }
  | { type: 'call-reason'; reason: CallReasonView | null; cleared?: string }
  | { type: 'call-rule-proposal'; rule: CallRuleView | null; cleared?: string }
  | { type: 'browser-plugins-changed' | typeof COMPUTER_USE_CHANGED }
  | { type: typeof CHATGPT_CONNECTION_CHANGED; state: ChatGptConnectionState }
  | { type: 'browser-install-progress'; text: string }
  | { type: 'browser-state'; threadId: string | null; state: BrowserSessionView }
  | { type: 'approval-resolved'; requestId: string; threadId?: string }
  | { type: 'workspace-changed'; threadId: string; open?: boolean }
  | { type: 'model-changed'; threadId: string; model: string }
  | { type: 'turn-start'; threadId: string; turnId: string; model: string; text: string; source?: 'routine' | 'voice' | 'task'; taskId?: string; attachments?: { name: string; image?: boolean }[] }
  | { type: 'turn-end'; threadId: string; turnId: string; source?: 'voice' | 'task' }
  | { type: 'skills-loaded'; threadId: string; turnId: string; names: string[] }
  | { type: 'context-compaction'; threadId: string; phase: 'started' | 'completed' | 'skipped'; summary?: string; beforeMessages?: number; afterMessages?: number }
  | { type: 'message-start' | 'message-end' | 'message-reset'; threadId: string; messageId: string }
  | { type: 'assistant-delta' | 'reasoning-delta'; threadId: string; messageId?: string; text: string }
  | { type: 'tool-call'; threadId: string; callId: string; name: string; args: unknown }
  | { type: 'tool-result'; threadId: string; callId: string; text: string; isError: boolean }
  | { type: 'usage'; threadId: string; prompt_tokens?: number; completion_tokens?: number; estimated_cost?: number }
  | { type: 'approval-request'; requestId: string; threadId: string; toolName: string; detail: string; routineId?: string; runId?: string; expiresAt?: string; subagentId?: string; subagentType?: string; subagentDescription?: string; voiceTaskId?: string }
  | { type: 'thread-cleared'; threadId: string }
  | { type: 'error'; threadId: string | null; message: string }
  | SubagentEvent
) & { sequence?: number };

export type CompanionCaptureItem = { id: string; ticketId: string; threadId: string; surface: 'main' | 'island'; attachment: {name: string; image: boolean; data: string} };

export type CallReasonChip = { kind: string; text: string };
export type CallReasonView = {
  id: string; reason: string; detail: string; urgency: 'silent' | 'normal' | 'urgent'; source: string;
  projectId?: string | null; threadId?: string | null; chips: CallReasonChip[]; actions: string[];
  delivery: string; at: string; expiresAt: string; resolution: string | null; rearmAt: string | null;
};
export type CallRuleView = {
  id: string; name: string; enabled: boolean; trigger: Record<string, unknown>;
  urgency: 'silent' | 'normal' | 'urgent'; userConfirmedUrgent: boolean; allowedAtNight: boolean;
  cooldownMinutes: number; reasonTemplate: string;
  history: { rings: number; cards: number; answered: number; dismissed: number; lastAt: string | null };
  mutedAt: string | null; proposedAt: string | null; proposedBy: 'user' | 'model';
};
export type CallStateView = {
  id: string | null; phase: 'idle' | 'ringing' | 'active'; threadId: string | null; threadName: string;
  message: string; source: 'camera' | 'screen'; startedAt: number; phoneFrameAt: number; videoReady: boolean;
  camera?: string; audio?: string; audioStats?: Record<string, unknown> | null;
  reason?: CallReasonView | null; target?: string;
};

export type DesktopApi = {
  redact(text: string): Promise<string>;
  invoke<T = unknown>(action: string, payload?: unknown): Promise<T>;
  onEvent(callback: (event: EngineEvent) => void): () => void;
  onMenuCommand(callback: (command: MenuCommand) => void): () => void;
  onUpdateEvent(callback: (event: UpdateEvent) => void): () => void;
  updateAction(action: 'check' | 'install'): Promise<boolean>;
  appAction(action: 'open-config-folder' | 'open-data-folder' | 'relaunch'): Promise<unknown>;
  windowAction(action: 'minimize' | 'maximize' | 'close'): Promise<boolean>;
  islandAction(action: IslandAction, options?: { animate?: boolean }): Promise<boolean>;
  onCursor(callback: (point: { x: number; y: number }) => void): () => void;
  openExternal(url: string): Promise<void>;
};

declare global { interface Window { ankita: DesktopApi } }
