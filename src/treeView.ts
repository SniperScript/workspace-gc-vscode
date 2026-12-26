import * as path from 'path';
import * as vscode from 'vscode';
import { FederationManager } from './federation';
import type { RoomSummary } from './types';

export type TreeElement =
  | { kind: 'tunnel-banner' }
  | { kind: 'room'; room: RoomSummary; isActive: boolean }
  | { kind: 'detail'; label: string; description: string; icon: string; roomKey: string; command?: vscode.Command };

export class RoomsTreeProvider implements vscode.TreeDataProvider<TreeElement> {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<TreeElement | undefined | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private activeRoomKey = '';
  private unreadByRoom = new Map<string, number>();

  constructor(private readonly federation: FederationManager) {}

  setActiveRoomKey(key: string): void {
    this.activeRoomKey = key;
    this.refresh();
  }

  setUnreadCounts(counts: Map<string, number>): void {
    this.unreadByRoom = new Map(counts);
    this.refresh();
  }

  getActiveRoomKey(): string {
    return this.activeRoomKey;
  }

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: TreeElement): vscode.TreeItem {
    if (element.kind === 'tunnel-banner') {
      const t = this.federation.hub.getTunnelState();
      const item = new vscode.TreeItem(
        `Public Live (${t.provider})`,
        vscode.TreeItemCollapsibleState.None,
      );
      item.description = t.publicUrl.replace(/^https?:\/\//, '');
      item.iconPath = new vscode.ThemeIcon('globe', new vscode.ThemeColor('testing.iconPassed'));
      item.tooltip = `Your hosted Group Chats are reachable worldwide via ${t.publicUrl}. Click to stop tunnel.`;
      item.command = {
        command: 'workspaceGc.togglePublicTunnel',
        title: 'Toggle Public Tunnel',
      };
      return item;
    }

    if (element.kind === 'room') {
      const { room, isActive } = element;
      const item = new vscode.TreeItem(
        room.name,
        vscode.TreeItemCollapsibleState.Collapsed,
      );
      const folderLabel = room.folderPath ? path.basename(room.folderPath) : '';
      const onlineCount = Math.max(room.kind === 'hosted' ? 1 : 0, room.onlineUserIds.length);
      const unread = this.unreadByRoom.get(room.key) || 0;
      const parts = [
        unread > 0 ? `${unread} unread` : '',
        room.kind === 'hosted' ? 'Host' : room.connected ? `Joined` : 'Offline',
        `${onlineCount} online`,
        folderLabel ? folderLabel : '',
      ].filter(Boolean);

      item.description = parts.join(' · ');
      item.contextValue = room.kind === 'hosted' ? 'room-hosted' : 'room-remote';
      item.iconPath = new vscode.ThemeIcon(
        unread > 0 ? 'bell-dot' : isActive ? 'comment-discussion' : 'comment',
        unread > 0
          ? new vscode.ThemeColor('notificationsInfoIcon.foreground')
          : isActive
            ? new vscode.ThemeColor('textLink.foreground')
            : undefined,
      );
      item.tooltip = new vscode.MarkdownString(
        [
          `**#${room.name}** (${room.kind === 'hosted' ? 'Hosted on your PC' : `Hosted by ${room.hostName}`})`,
          room.folderPath ? `Bound Folder: \`${room.folderPath}\`` : 'No local folder bound',
          `Members (${room.members.length}): ${room.memberProfiles.map((m) => m.name).join(', ') || room.hostName}`,
          room.aiModels.length
            ? `AI Models: ${room.aiModels.map((m) => m.mention).join(', ')}`
            : 'Human-only chat (add AI anytime)',
        ].join('\n\n'),
      );
      item.command = {
        command: 'workspaceGc.selectRoom',
        title: 'Select Group Chat',
        arguments: [room.key],
      };
      return item;
    }

    const detail = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.None);
    detail.description = element.description;
    detail.iconPath = new vscode.ThemeIcon(element.icon);
    if (element.command) detail.command = element.command;
    return detail;
  }

  getChildren(element?: TreeElement): TreeElement[] {
    if (!element) {
      const items: TreeElement[] = [];
      const tunnel = this.federation.hub.getTunnelState();
      if (tunnel.status === 'running' && tunnel.publicUrl) {
        items.push({ kind: 'tunnel-banner' });
      }
      const rooms = this.federation.listAllRooms();
      for (const room of rooms) {
        items.push({
          kind: 'room',
          room,
          isActive: room.key === this.activeRoomKey,
        });
      }
      return items;
    }

    if (element.kind === 'room') {
      const r = element.room;
      const children: TreeElement[] = [];

      if (r.kind === 'hosted') {
        children.push({
          kind: 'detail',
          roomKey: r.key,
          label: r.folderPath ? path.basename(r.folderPath) : 'Bind Project Folder...',
          description: r.folderPath ? r.branchName : 'Isolated per-GC folder',
          icon: 'folder',
          command: {
            command: 'workspaceGc.bindFolder',
            title: 'Bind Project Folder',
            arguments: [{ room: r }],
          },
        });
      }

      children.push({
        kind: 'detail',
        roomKey: r.key,
        label: 'Copy Invite Token',
        description: r.kind === 'hosted' ? 'Share with friends' : r.hostUrl.replace(/^https?:\/\//, ''),
        icon: 'link',
        command: {
          command: 'workspaceGc.copyInvite',
          title: 'Copy Secure Invite Token',
          arguments: [{ room: r }],
        },
      });

      const memberNames =
        r.memberProfiles.map((m) => m.name).join(', ') || r.hostName || 'You';
      children.push({
        kind: 'detail',
        roomKey: r.key,
        label: `Members (${r.members.length})`,
        description: memberNames,
        icon: 'organization',
      });

      children.push({
        kind: 'detail',
        roomKey: r.key,
        label: r.aiModels.length ? `AI (${r.aiModels.length})` : 'Attach AI Model...',
        description: r.aiModels.map((m) => m.mention).join(' ') || 'Gemini, Antigravity, Local LM',
        icon: 'hubot',
        command: {
          command: 'workspaceGc.configureModels',
          title: 'Configure AI Models',
          arguments: [r.key],
        },
      });

      return children;
    }

    return [];
  }
}
