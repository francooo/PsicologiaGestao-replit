import { useQuery } from '@tanstack/react-query';

import { api } from './client';
import { appendFile } from '@/utils/files';

// The assistant (chat with tools). Same API as the web panel: server/routes/agent.ts

export type AgentActionStatus = 'pending' | 'processing' | 'confirmed' | 'cancelled' | 'expired' | 'failed';

/** Confirmation card built by the server (server/agent/card.ts): drawn as is for any operation. */
export interface AgentCard {
  title: string;
  tone: 'default' | 'warning';
  icon?: string;
  rows: { label: string; value: string }[];
  confirmLabel: string;
  cancelLabel: string;
  /** Opened with Confirmar (e.g. WhatsApp with the message ready). */
  openOnConfirm?: string;
}

export interface AgentAction {
  id: number;
  /** room_booking.create | room_booking.cancel | a catalog operation (criar_consulta, remarcar_consulta…) */
  type: string;
  status: AgentActionStatus;
  card: AgentCard;
  /** Query keys to reload once it is confirmed. */
  invalidates: string[];
  result: { error?: string } | null;
  expiresAt: string;
}

export interface AgentMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  viaAudio: boolean;
  createdAt: string;
  action: AgentAction | null;
}

export interface AgentConversation {
  conversationId: number | null;
  messages: AgentMessage[];
}

export const AGENT_CONVERSATION_KEY = ['/api/agent/conversation'];

/** Off when the server has no AI key or the clinic's plan has no AI; keyed by clinic so a switch never reuses the answer. */
export const useAgentStatus = (companyId: number | undefined) =>
  useQuery({
    queryKey: ['/api/agent/status', companyId],
    queryFn: () => api<{ enabled: boolean }>('/api/agent/status'),
    enabled: companyId !== undefined,
    staleTime: 5 * 60_000,
  });

export const useAgentConversation = () =>
  useQuery({ queryKey: AGENT_CONVERSATION_KEY, queryFn: () => api<AgentConversation>('/api/agent/conversation') });

export const sendAgentMessage = (text: string, viaAudio: boolean) =>
  api<{ conversationId: number; userMessage: AgentMessage; reply: AgentMessage }>('/api/agent/messages', {
    method: 'POST',
    body: { text, viaAudio },
  });

export const resolveAgentAction = (id: number, verb: 'confirm' | 'cancel') =>
  api<{ action: AgentAction; message: AgentMessage }>(`/api/agent/actions/${id}/${verb}`, { method: 'POST' });

export const newAgentConversation = () => api<AgentConversation>('/api/agent/conversation/new', { method: 'POST' });

/** Speech to text for a recorded voice message (m4a from expo-audio). */
export async function transcribeAudio(uri: string) {
  const form = new FormData();
  appendFile(form, 'audio', { uri, name: 'mensagem.m4a', type: 'audio/m4a' });
  return (await api<{ text: string }>('/api/agent/transcribe', { method: 'POST', body: form })).text;
}
