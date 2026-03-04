export type AssistantScope = 'assistant' | 'overseer'
export type GenerationStatus = 'idle' | 'generating' | 'error'

export interface CoreUser {
  id?: number | string | null
  username?: string | null
  fullName?: string | null
  role?: string | null
}

export interface AuthzAdapter {
  hasPermission: (permissionName: string) => boolean
  currentUser?: CoreUser | null
}

export interface NavigationAdapter {
  openConversation?: (id: number) => void
  openTicket?: (ticketId: string) => void
  openTask?: (taskId: number) => void
}

export interface RealtimeAdapter<TPayload = unknown> {
  subscribe: (handler: (payload: TPayload) => void) => () => void
}

export interface AssistantAttachment {
  id: string
  name: string
  mimeType: string
  dataUrl: string
  size: number
}

export type AssistantToolStatus = 'executing' | 'completed' | 'error' | 'failed'

export interface AssistantToolCall {
  id: string
  tool: string
  status: AssistantToolStatus
  arguments: Record<string, unknown>
  result?: unknown
  error?: string | null
}

export interface AssistantMessage {
  id: string
  role: 'user' | 'assistant' | 'tool' | 'system'
  content: string
  createdAt: string | null
  toolCalls?: AssistantToolCall[] | null
}

export interface AssistantConversationSummary {
  id: number
  scope: AssistantScope
  title: string | null
  createdAt: string
  updatedAt: string
  lastMessageAt: string
  generationStatus: GenerationStatus
  lastModel?: string | null
}

export interface AssistantConversation extends AssistantConversationSummary {
  messages: AssistantMessage[]
}

export type AssistantStreamEvent =
  | { type: 'ack'; conversation_id: number; message_id: string }
  | { type: 'text'; content: string; conversation_id?: number | null }
  | { type: 'message'; message: AssistantMessage; conversation_id?: number | null }
  | { type: 'tool_call'; tool: string; tool_call_id: string; args: Record<string, unknown>; status: AssistantToolStatus; conversation_id?: number | null }
  | { type: 'tool_result'; tool: string; tool_call_id: string; status: AssistantToolStatus; result: unknown; conversation_id?: number | null }
  | { type: 'conversation_title_updated'; conversation_id: number; title: string }
  | { type: 'done'; conversation_id?: number | null }
  | { type: 'error'; error: string; detail?: string; conversation_id?: number | null }

export interface AssistantSendPayload {
  conversation_id: number | null
  message: string
  scope?: AssistantScope
  model?: string
  trigger_mode?: string
  trigger_reason?: string
  attachments?: Array<{ id: string; name: string; mime_type: string; data_url: string; size: number }>
}

export interface AssistantDataAdapter {
  listConversations: (scope: AssistantScope) => Promise<AssistantConversationSummary[]>
  getConversation: (id: number, scope: AssistantScope) => Promise<AssistantConversation>
  sendMessage: (
    payload: AssistantSendPayload,
    signal: AbortSignal,
    onEvent: (event: AssistantStreamEvent) => void,
  ) => Promise<void>
  deleteConversation: (id: number) => Promise<void>
  resetConversationStatus: (id: number) => Promise<boolean>
  updateConversationTitle: (id: number, title: string) => Promise<void>
  listAvailableModels?: () => Promise<Array<{ id: string; label: string }>>
}

export type TicketFlowStage = 'ingestion' | 'triage' | 'planning' | 'workflow_approval' | 'running' | 'review' | 'merge' | 'finished'

export interface TicketSummaryLite {
  ticket_id: string
  title?: string | null
  stage: string
  source_type?: string | null
  owner_display_name?: string | null
  total_tasks?: number
  completed_tasks?: number
  failed_tasks?: number
  pending_tasks?: number
  last_updated_at?: string | null
  created_at?: string | null
}

export interface TicketHistoryEntryLite {
  id?: number
  stage: string
  created_at: string
  details?: Record<string, unknown> | null
}

export interface CreateTicketPayload {
  prompt: string
  agent_type?: string
  llm_model?: string
  title?: string
  start_paused?: boolean
}

export interface TicketFlowDataAdapter {
  listTickets: (params?: Record<string, unknown>) => Promise<TicketSummaryLite[]>
  listTasks?: (params?: Record<string, unknown>) => Promise<unknown[]>
  getTicketHistory: (ticketId: string) => Promise<TicketHistoryEntryLite[]>
  createTicket: (payload: CreateTicketPayload) => Promise<void>
  pauseTicket: (ticketId: string) => Promise<void>
  resumeTicket: (ticketId: string) => Promise<void>
  cancelTicket: (ticketId: string, reason?: string) => Promise<void>
  approveTicket: (ticketId: string) => Promise<void>
  assignTicket?: (ticketId: string, payload: Record<string, unknown>) => Promise<void>
  updateAgentType?: (ticketId: string, agentType: string) => Promise<void>
  updateModel?: (ticketId: string, model: string) => Promise<void>
}

export interface TaskLogItem {
  id: number
  created_at: string
  worker_id?: string | null
  task_id?: number | null
  task_run_id?: number | null
  log_type?: string | null
  log_level?: string | null
  level?: string | null
  message?: string | null
  traceback?: string | null
  tool_name?: string | null
  success?: boolean | null
  extradata?: Record<string, unknown> | null
}

export interface TaskLogsDataAdapter {
  listRecentLogs: (filter?: { limit?: number; level?: string; worker_id?: string }) => Promise<TaskLogItem[]>
  getTaskLogs: (taskId: number, params?: { log_level?: string; skip?: number; limit?: number }) => Promise<TaskLogItem[]>
  deleteLog: (id: number) => Promise<void>
  deleteLogsUpTo: (beforeIso: string, opts?: { worker_id?: string; level?: string }) => Promise<void>
  resumeGemini?: (taskId: number, payload?: { interaction_id?: string; last_event_id?: string | null }) => Promise<void>
}
