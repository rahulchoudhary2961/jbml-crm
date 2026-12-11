'use client';

import { useState } from 'react';
import { Button, Avatar } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { FileText, Paperclip, MessageCircle, Lightbulb, Send, Plus } from 'lucide-react';
import { chats, salesTeamMessages, salesTeamInfo } from './messenger-data';

export function MessengerView() {
  const [tab, setTab] = useState<'all' | 'unread' | 'channels' | 'groups'>('all');
  const [selectedChat, setSelectedChat] = useState(chats[0]);
  const [messageInput, setMessageInput] = useState('');
  const [isTyping, setIsTyping] = useState(false);

  const unreadCount = chats.reduce((sum, c) => sum + (c.unread || 0), 0);

  return (
    <div className="mx-auto flex max-w-design h-screen flex-row gap-0">
      {/* Left sidebar - Chat list */}
      <div className="flex w-72 flex-col gap-3 border-r border-line bg-surface-subtle p-4">
        {/* Header */}
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-2xl font-semibold">Messenger</h1>
          <Button size="sm" variant="primary">New chat</Button>
        </div>

        {/* Tabs */}
        <div className="flex gap-2 border-b border-line pb-2">
          {(['all', 'unread', 'channels', 'groups'] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={cn(
                'px-2 py-1 text-sm font-medium rounded',
                tab === t ? 'bg-ink text-white' : 'text-ink-500 hover:bg-surface',
              )}
            >
              {t === 'unread' ? `Unread${unreadCount > 0 ? ` (${unreadCount})` : ''}` : t.charAt(0).toUpperCase() + t.slice(1)}
            </button>
          ))}
        </div>

        {/* External section */}
        <div className="text-xs font-semibold text-ink-500">External</div>

        {/* Search */}
        <input
          type="search"
          placeholder="Search chats and messages"
          className="h-8 w-full rounded-md border border-line bg-surface px-3 text-sm placeholder:text-ink-placeholder focus:outline-none focus:ring"
        />

        {/* Chat list */}
        <div className="flex-1 space-y-1 overflow-y-auto">
          {chats.map((chat) => (
            <button
              key={chat.id}
              onClick={() => setSelectedChat(chat)}
              className={cn(
                'w-full rounded-lg p-3 text-left transition-colors hover:bg-surface',
                selectedChat.id === chat.id && 'bg-primary-faint',
              )}
            >
              <div className="flex items-start gap-2">
                {chat.avatar && (
                  <div className="mt-0.5 flex h-10 w-10 items-center justify-center rounded-full bg-primary text-white text-sm font-semibold">
                    {chat.avatar}
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="font-medium text-ink truncate">{chat.name}</p>
                    <span className="text-xs text-ink-500 whitespace-nowrap">{chat.timestamp}</span>
                  </div>
                  <p className="text-sm text-ink-500 truncate">{chat.lastMessage}</p>
                  {chat.isExternal && (
                    <p className="text-xs text-warning-strong font-medium">External</p>
                  )}
                </div>
                {chat.unread && (
                  <div className="flex h-6 w-6 items-center justify-center rounded-full bg-info text-white text-xs font-semibold">
                    {chat.unread}
                  </div>
                )}
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* Main chat area */}
      <div className="flex flex-1 flex-col">
        {/* Chat header */}
        <div className="border-b border-line bg-surface p-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="text-xl font-semibold">{selectedChat.name}</h2>
              <p className="text-sm text-ink-500">
                {selectedChat.members} members {selectedChat.online ? `· ${selectedChat.online} online` : ''}
              </p>
            </div>
            <div className="flex gap-2">
              <Button size="sm">Audio call</Button>
              <Button size="sm" variant="primary">Video call</Button>
            </div>
          </div>
        </div>

        {/* Messages area */}
        <div className="flex-1 overflow-y-auto space-y-4 p-4">
          {/* Unread alert */}
          <div className="rounded-lg border border-info-line bg-info-faint p-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm text-info-strong">
                <span className="font-semibold">18 unread messages.</span> Get a short summary before you scroll.
              </p>
              <Button size="sm" variant="ghost">Summarise with AI</Button>
            </div>
          </div>

          {/* Messages */}
          <div className="space-y-3">
            <p className="text-xs text-ink-500 text-center">Today</p>
            {salesTeamMessages.map((msg) => (
              <div key={msg.id} className="flex gap-3">
                <Avatar size="sm" initials={msg.user.initials} tone="info" label={msg.user.name} />
                <div className="flex-1 min-w-0">
                  <div className="flex items-baseline gap-2">
                    <p className="font-semibold text-sm text-ink">{msg.user.name}</p>
                    <p className="text-xs text-ink-500">{msg.timestamp}</p>
                  </div>
                  {msg.type === 'text' && (
                    <p className="text-sm text-ink mt-1 break-words">
                      {msg.content.split(/(@\w+)/).map((part, i) =>
                        part.startsWith('@') ? (
                          <span key={i} className="text-primary font-medium">
                            {part}
                          </span>
                        ) : (
                          part
                        ),
                      )}
                    </p>
                  )}
                  {msg.type === 'file' && msg.file && (
                    <div className="mt-2 flex items-center gap-2 rounded-lg border border-line bg-surface-subtle p-2">
                      <FileText size={16} className="text-ink-500" />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-ink truncate">{msg.file.name}</p>
                        <p className="text-xs text-ink-500">{msg.file.size}</p>
                      </div>
                      {msg.file.action && (
                        <a href={msg.file.action.link} className="text-xs text-primary hover:underline">
                          {msg.file.action.text}
                        </a>
                      )}
                    </div>
                  )}
                  {msg.type === 'system' && (
                    <p className="text-sm text-info-strong mt-1">
                      <a href={msg.taskCreated?.link} className="text-primary hover:underline">
                        {msg.content}
                      </a>
                    </p>
                  )}
                </div>
              </div>
            ))}

            {/* Typing indicator */}
            {isTyping && (
              <div className="flex gap-3">
                <Avatar size="sm" initials="KN" tone="info" />
                <div className="flex items-center gap-1">
                  <p className="text-sm text-ink-500">Kavya is typing</p>
                  <div className="flex gap-1">
                    <div className="h-2 w-2 rounded-full bg-ink-300 animate-bounce" />
                    <div className="h-2 w-2 rounded-full bg-ink-300 animate-bounce delay-100" />
                    <div className="h-2 w-2 rounded-full bg-ink-300 animate-bounce delay-200" />
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Message input */}
        <div className="border-t border-line bg-surface p-4">
          <div className="space-y-2">
            <input
              type="text"
              value={messageInput}
              onChange={(e) => setMessageInput(e.target.value)}
              placeholder={`Message ${selectedChat.name}`}
              className="w-full rounded-md border border-line bg-surface px-4 py-2 text-base placeholder:text-ink-placeholder focus:outline-none focus:ring"
            />
            <div className="flex items-center gap-2 flex-wrap">
              <button className="p-2 hover:bg-surface-subtle rounded-md">
                <Paperclip size={18} className="text-ink-500" />
              </button>
              <button className="text-sm text-ink-700 hover:bg-surface-subtle px-3 py-1 rounded-md flex items-center gap-1">
                <span>@ Mention</span>
              </button>
              <button className="text-sm text-ink-700 hover:bg-surface-subtle px-3 py-1 rounded-md flex items-center gap-1">
                <MessageCircle size={16} />
                <span>Create task</span>
              </button>
              <button className="text-sm text-ink-700 hover:bg-surface-subtle px-3 py-1 rounded-md flex items-center gap-1">
                <Lightbulb size={16} />
                <span>Write with AI</span>
              </button>
              <Button
                size="sm"
                variant="primary"
                className="ml-auto"
                onClick={() => {
                  setMessageInput('');
                  setIsTyping(true);
                  setTimeout(() => setIsTyping(false), 2000);
                }}
              >
                <Send size={16} />
                Send
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* Right sidebar - Group info */}
      {selectedChat.isGroup && (
        <div className="w-80 border-l border-line bg-surface-subtle p-4 overflow-y-auto">
          {/* Group header */}
          <div className="mb-4 pb-4 border-b border-line">
            <div className="flex items-center justify-center mb-3">
              <div className="flex h-20 w-20 items-center justify-center rounded-full bg-primary text-white text-2xl font-semibold">
                {salesTeamInfo.avatar}
              </div>
            </div>
            <h3 className="text-lg font-semibold text-center">{salesTeamInfo.name}</h3>
            <p className="text-xs text-ink-500 text-center mt-1">{salesTeamInfo.description}</p>
          </div>

          {/* Action buttons */}
          <div className="flex gap-2 mb-4">
            <Button size="sm" className="flex-1">Meet</Button>
            <Button size="sm" className="flex-1">Tasks</Button>
            <Button size="sm" className="flex-1">Mute</Button>
          </div>

          {/* Members */}
          <div className="mb-4 pb-4 border-b border-line">
            <h4 className="text-sm font-semibold mb-2">Members · {salesTeamInfo.memberCount}</h4>
            <div className="flex items-center gap-1 flex-wrap">
              {salesTeamInfo.members.map((m) => (
                <Avatar
                  key={m.id}
                  size="sm"
                  initials={m.initials}
                  tone={m.online ? 'success' : 'neutral'}
                  label={m.name}
                />
              ))}
              <button className="flex h-8 w-8 items-center justify-center rounded-full border-2 border-dashed border-line hover:bg-surface">
                <Plus size={14} className="text-ink-500" />
              </button>
            </div>
          </div>

          {/* Pinned */}
          <div className="mb-4 pb-4 border-b border-line">
            <h4 className="text-sm font-semibold mb-2">Pinned</h4>
            <p className="text-xs text-ink-700">
              {salesTeamInfo.pinnedMessages[0]?.text}
            </p>
          </div>

          {/* Shared files */}
          <div className="mb-4 pb-4 border-b border-line">
            <h4 className="text-sm font-semibold mb-2">Shared files</h4>
            <div className="space-y-2">
              {salesTeamInfo.sharedFiles.map((file, i) => (
                <div key={i} className="flex items-center gap-2 text-xs">
                  <FileText size={14} className="text-ink-500" />
                  <a href="#" className="text-primary hover:underline truncate">
                    {file.name}
                  </a>
                </div>
              ))}
            </div>
          </div>

          {/* Retention */}
          <p className="text-xs text-ink-500">
            Messages are kept for: <span className="font-medium">forever</span> · Guests can&apos;t see history from before they joined
          </p>
        </div>
      )}
    </div>
  );
}
