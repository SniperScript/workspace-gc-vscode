export interface UserIdentity {
  id: string;
  name: string;
  email?: string;
  avatarUrl?: string;
  avatarDataUrl?: string;
  deviceId?: string;
  authProvider?: 'local' | 'google' | 'github';
  createdAt: string;
}

export interface PeerSharedFolderInfo {
  userId: string;
  userName: string;
  folderName: string;
  writable: boolean;
  online: boolean;
  isHost: boolean;
}

export type TunnelProviderName = 'auto' | 'serveo' | 'cloudflared' | 'localtunnel' | 'localhost.run';

export interface ChatAttachment {
  id: string;
  kind: 'image' | 'file';
  name: string;
  mimeType: string;
  /** Base64 payload WITHOUT `data:...;base64,` prefix */
  dataBase64: string;
  width?: number;
  height?: number;
}

export interface AgyQuotaBucket {
  id: string;
  label: string;
  window: 'weekly' | '5h' | string;
  remainingPercent: number | null;
  usedPercent: number | null;
  disabled?: boolean;
  detail: string;
  resetsAt?: string;
  resetHuman?: string;
}

export interface AgyQuotaGroup {
  name: string;
  description?: string;
  buckets: AgyQuotaBucket[];
}

export interface AgyStatusSummary {
  installed: boolean;
  binaryPath: string;
  authenticated: boolean;
  planLabel?: string;
  groups: AgyQuotaGroup[];
  quotas: AgyQuotaBucket[];
  checkedAt: string;
}

export interface ChatPollOption {
  id: string;
  text: string;
  voterIds: string[];
}

export interface ChatPoll {
  id: string;
  question: string;
  options: ChatPollOption[];
  allowMultiple: boolean;
  createdByUserId: string;
  createdByName: string;
  closed?: boolean;
  createdAt: string;
}

export interface NameChangeRequest {
  id: string;
  roomId: string;
  userId: string;
  currentName: string;
  requestedName: string;
  status: 'pending' | 'approved' | 'denied';
  createdAt: string;
  decidedByName?: string;
  decidedAt?: string | null;
}

export interface ScheduledPrompt {
  id: string;
  roomId: string;
  channelId: string;
  prompt: string;
  modelMention?: string;
  createdByUserId: string;
  createdByName: string;
  nextRunAt: string;
  intervalMinutes: number;
  lastRunAt?: string | null;
  runCount: number;
  enabled: boolean;
  createdAt: string;
}

export interface AiModelDescriptor {
  id: string;
  provider:
    | 'agy-cli'
    | 'gemini'
    | 'google-oauth'
    | 'antigravity'
    | 'orchestrator'
    | 'ollama'
    | 'local-openai'
    | 'vscode-lm'
    | 'chatgpt'
    | 'claude'
    | 'deepseek';
  model: string;
  label: string;
  mention: string;
  family?: string;
  effort?: 'low' | 'medium' | 'high' | 'xhigh';
  ready: boolean;
  note: string;
}

export interface ChannelFileFact {
  path: string;
  action: 'created' | 'edited' | 'deleted';
  by: string;
  at: string;
}

export interface RoomChannelMemory {
  summary: string;
  fileFacts: ChannelFileFact[];
  agyConversationIdByModel: Record<string, string>;
  lastSummarizedCount: number;
  updatedAt: string;
}

export interface TokenUsageRecord {
  promptTokens: number;
  completionTokens: number;
  thinkingTokens?: number;
  totalTokens: number;
  model: string;
  billedToUserId: string;
  billedToUserName: string;
  roomKey?: string;
  timestamp: string;
}

export interface TokenUsageSummary {
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalThinkingTokens: number;
  totalTokens: number;
  budgetTokens: number;
  percentUsed: number;
  requestCount: number;
  byModel: Record<string, { prompt: number; completion: number; thinking: number; total: number; calls: number }>;
  recent: TokenUsageRecord[];
}

export interface RoomChannel {
  id: string;
  name: string;
  description?: string;
  kind: 'general' | 'subgroup' | 'solo';
  /** Empty for 'general' (all room members); explicit user IDs for 'subgroup'; [myUserId] for 'solo' */
  memberIds: string[];
  createdByUserId: string;
  createdAt: string;
}

export interface ToolEventRecord {
  tool: string;
  ok: boolean;
  artifactId?: string | null;
  preview?: string;
  targetName?: string;
}

export interface PeerActivity {
  userId: string;
  userName: string;
  filePath: string;
  line: number;
  endLine?: number;
  column?: number;
  updatedAt: string;
}

export interface TerminalRunCard {
  id: string;
  command: string;
  cwdLabel: string;
  output: string;
  exitCode: number | null;
  durationMs: number;
  ranByName: string;
  running?: boolean;
}

export interface RoomCheckpointSummary {
  id: string;
  roomKey: string;
  label: string;
  createdBy: string;
  filePaths: string[];
  manual?: boolean;
  createdAt: string;
}

export interface SyncConflictRecord {
  path: string;
  localContent: string;
  remoteContent: string;
  mergedWithMarkers: string;
  detectedAt: string;
}

export interface RoomTask {
  id: string;
  roomId: string;
  title: string;
  status: 'todo' | 'doing' | 'done';
  assignee?: string;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessage {
  id: string;
  roomId: string;
  /** Defaults to 'general' for backwards compatibility */
  channelId: string;
  senderType: 'human' | 'ai' | 'system';
  senderId: string | null;
  senderName: string;
  modelId?: string | null;
  delegatedByModel?: string | null;
  billedToUserId?: string | null;
  billedToUserName?: string | null;
  tokenUsage?: {
    promptTokens: number;
    completionTokens: number;
    thinkingTokens?: number;
    totalTokens: number;
    model: string;
  } | null;
  content: string;
  attachments?: ChatAttachment[];
  poll?: ChatPoll | null;
  thoughts?: string;
  toolEvents?: ToolEventRecord[];
  checkpoint?: RoomCheckpointSummary | null;
  terminalRun?: TerminalRunCard | null;
  replyToId?: string | null;
  reactions?: Record<string, string[]>;
  pinned?: boolean;
  clientMsgId?: string;
  /** True when queued locally while the Host is offline and awaiting sync */
  pendingSync?: boolean;
  editedAt?: string;
  createdAt: string;
}

export interface RoomApproval {
  id: string;
  roomId: string;
  channelId: string;
  targetUserId: string;
  targetName: string;
  triggeredByUserId: string;
  triggeredByName: string;
  modelLabel: string;
  toolName: string;
  toolArgs: Record<string, unknown>;
  previewDiff: string;
  status: 'pending' | 'approved' | 'denied';
  executionOutput?: string;
  createdAt: string;
  decidedAt?: string | null;
}

export interface RoomArtifact {
  id: string;
  roomId: string;
  channelId?: string;
  kind: 'diff' | 'terminal' | 'file';
  title: string;
  filePath?: string;
  oldContent?: string;
  newContent?: string;
  content: string;
  createdBy: string;
  createdAt: string;
}

export interface ProjectFileEntry {
  path: string;
  type: 'file' | 'dir';
  size: number;
  mtimeMs: number;
  sha256?: string;
}

export interface ProjectSyncManifest {
  roomId: string;
  folderName: string;
  branchName: string;
  revision: number;
  hasGitRemote: boolean;
  files: ProjectFileEntry[];
  deletedPaths?: string[];
  generatedAt: string;
}

export interface SyncFilePayload {
  path: string;
  content: string;
  encoding: 'utf8' | 'base64';
  deleted?: boolean;
  sha256?: string;
  /** Optional common-ancestor UTF-8 content when pushing against a diverged remote hash */
  baseContent?: string;
}

export interface SyncStatus {
  state: 'idle' | 'syncing' | 'synced' | 'error';
  localMirrorPath: string;
  fileCount: number;
  revision: number;
  lastSyncedAt: string;
  detail: string;
}

export interface RoomStatus {
  state: 'idle' | 'thinking' | 'tool_call' | 'waiting_approval';
  detail: string;
  activeRuns?: number;
}

export interface BackupHostEndpoint {
  userId: string;
  userName: string;
  url: string;
  updatedAt: string;
}

export interface RoomSummary {
  /** Federated unique key: `local:<roomId>` or `remote:<roomKey>` */
  key: string;
  id: string;
  kind: 'hosted' | 'remote';
  name: string;
  projectTag: string;
  hostUrl: string;
  hostUserId: string;
  hostName: string;
  adminUserIds: string[];
  nameLockedUserIds?: string[];
  members: string[];
  memberProfiles: UserIdentity[];
  onlineUserIds: string[];
  aiModels: AiModelDescriptor[];
  channels: RoomChannel[];
  folderPath: string;
  branchName: string;
  allowPeerDirectEdit: boolean;
  autoApproveLocalAi: boolean;
  baseModelId?: string;
  baseModelAutoReply?: boolean;
  filesRevision: number;
  sharedLocalModels?: AiModelDescriptor[];
  peerShares?: PeerSharedFolderInfo[];
  peerActivities?: PeerActivity[];
  backupHosts?: BackupHostEndpoint[];
  activeCoHostUrl?: string;
  activeCoHostName?: string;
  pendingOutboxCount?: number;
  notes: string;
  messageCount: number;
  lastMessagePreview: string;
  lastActivityAt: string;
  connected: boolean;
  createdAt: string;
}

export interface RoomBundle {
  room: RoomSummary;
  messages: ChatMessage[];
  approvals: RoomApproval[];
  artifacts: RoomArtifact[];
  nameRequests: NameChangeRequest[];
  schedules: ScheduledPrompt[];
  tasks?: RoomTask[];
  status: RoomStatus;
}

export interface PendingOutboxItem {
  id: string;
  roomKey: string;
  kind: 'user_message' | 'ai_reply';
  channelId: string;
  content: string;
  replyToId?: string | null;
  attachments?: ChatAttachment[];
  preferredModelId?: string;
  modelId?: string;
  modelLabel?: string;
  senderName?: string;
  thoughts?: string;
  toolEvents?: ChatMessage['toolEvents'];
  tokenUsage?: ChatMessage['tokenUsage'];
  checkpoint?: RoomCheckpointSummary | null;
  terminalRun?: TerminalRunCard | null;
  isError?: boolean;
  createdAt: string;
}

export interface JoinedRemoteRoomRecord {
  key: string;
  remoteRoomId: string;
  hostUrl: string;
  roomSecret: string;
  memberToken: string;
  myRemoteUserId: string;
  cachedName: string;
  projectTag: string;
  /** Optional local VS Code folder bound by this peer for solo AI & approved cross-machine edits */
  localFolderPath?: string;
  /** Optional explicit folder on this peer's PC shared back to the team */
  sharedFolderPath?: string;
  allowTeamPeerFs?: boolean;
  /** Persisted offline snapshot so joined groups & recent chat history survive VS Code restarts even while Host is offline */
  lastCachedBundle?: RoomBundle;
  /** Known Co-Host failover endpoints advertised while Primary Host was online */
  backupHosts?: BackupHostEndpoint[];
  /** Persisted outbox of messages/AI replies queued while Primary Host was offline */
  pendingOutbox?: PendingOutboxItem[];
  /** Modified/created relative file paths awaiting auto-sync to Primary Host */
  pendingDirtyFiles?: string[];
  /** Deleted relative file paths awaiting auto-sync to Primary Host */
  pendingDeletedFiles?: string[];
  lastSeenAt?: string;
  joinedAt: string;
}

export interface TunnelStatus {
  status: 'stopped' | 'starting' | 'running' | 'error';
  publicUrl: string;
  provider: string;
  verified: boolean;
  error: string;
}

export interface ProviderSecrets {
  geminiApiKey: string;
  googleAccessToken: string;
  googleRefreshToken: string;
  googleUserEmail: string;
  chatgptApiKey: string;
  claudeApiKey: string;
  deepseekApiKey: string;
  customOpenAiKey?: string;
}

export interface ResolvedSyntaxTokens {
  keyword: string;
  string: string;
  number: string;
  comment: string;
  func: string;
  type: string;
  variable: string;
  operator: string;
}

export interface ResolvedVsCodeTheme {
  themeName: string;
  isLight: boolean;
  fontFamily: string;
  fontSize: number;
  colors: Record<string, string>;
  syntax: ResolvedSyntaxTokens;
}
