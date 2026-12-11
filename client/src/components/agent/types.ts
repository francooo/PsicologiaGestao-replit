// Shapes returned by /api/agent (server/routes/agent.ts)

export type AgentActionStatus = "pending" | "processing" | "confirmed" | "cancelled" | "expired" | "failed";

/** Confirmation card built by the server (server/agent/card.ts): drawn as is for any operation. */
export type AgentCard = {
  title: string;
  tone: "default" | "warning";
  icon?: string;
  rows: { label: string; value: string }[];
  confirmLabel: string;
  cancelLabel: string;
  /** Opened in the same click as Confirmar (e.g. WhatsApp with the message ready). */
  openOnConfirm?: string;
};

export type AgentAction = {
  id: number;
  /** room_booking.create | room_booking.cancel | a catalog operation (criar_consulta, remarcar_consulta…) */
  type: string;
  status: AgentActionStatus;
  card: AgentCard;
  /** Query keys to reload once it is confirmed (agenda, salas…). */
  invalidates: string[];
  result: { error?: string } | null;
  expiresAt: string;
};

export type AgentMessage = {
  id: number;
  role: "user" | "assistant";
  content: string;
  viaAudio: boolean;
  createdAt: string;
  action: AgentAction | null;
};

export type AgentConversation = { conversationId: number | null; messages: AgentMessage[] };

export const CONVERSATION_KEY = ["/api/agent/conversation"];
