export interface UserIdentity {
  id: string;
  name: string;
  email?: string;
  authProvider?: 'local' | 'google' | 'github';
  createdAt: string;
}

export interface AiModelDescriptor {
  id: string;
  provider: 'gemini' | 'google-oauth' | 'antigravity' | 'ollama' | 'local-openai' | 'vscode-lm' | 'chatgpt' | 'claude' | 'deepseek';
  model: string;
  label: string;
  mention: string;
  ready: boolean;
  note: string;
}

export interface ToolEventRecord {
  tool: string;
  ok: boolean;
  artifactId?: string | null;
  preview?: string;
}

export interface ChatMessage {
  id: string;
  roomId: string;
  senderType: 'human' | 'ai' | 'system';
  senderId: string | null;
  senderName: string;
  modelId?: string | null;
  content: string;
  thoughts?: string;
  toolEvents?: ToolEventRecord[];
  replyToId?: string | null;
  reactions?: Record<string, string[]>;
  pinned?: boolean;
  createdAt: string;
}

export interface RoomApproval {
  id: string;
  roomId: string;
  targetUserId: string;
  targetName: string;
  triggeredByUserId: string;
  triggeredByName: string;
  modelLabel: string;
  toolName: string;
  toolArgs: Record<string, unknown>;
  previewDiff: string;
  status: 'pending' | 'approved' | 'denied';
  createdAt: string;
  decidedAt?: string | null;
}

export interface RoomArtifact {
  id: string;
  roomId: string;
  kind: 'diff' | 'terminal' | 'file';
  title: string;
  filePath?: string;
  oldContent?: string;
  newContent?: string;
  content: string;
  createdBy: string;
  createdAt: string;
}

export interface RoomStatus {
  state: 'idle' | 'thinking' | 'tool_call' | 'waiting_approval';
  detail: string;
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
  members: string[];
  memberProfiles: UserIdentity[];
  onlineUserIds: string[];
  aiModels: AiModelDescriptor[];
  folderPath: string;
  branchName: string;
  allowPeerDirectEdit: boolean;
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
  status: RoomStatus;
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
  customOpenAiKey: string;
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
