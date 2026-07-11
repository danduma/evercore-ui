import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from '@/components/ui/shadcn-io/ai/conversation'
import {
  PromptInputToolbar,
  PromptInputTools,
} from '@/components/ui/shadcn-io/ai/prompt-input'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ButtonGroup, ButtonGroupItem } from '@/components/ui/button-group'
import { cn } from '@/lib/utils'
import { Sheet, SheetContent, SheetTrigger, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet'
import { assistantManager } from '@/components/dashboard/dashboard/managers/AssistantManager'
import { MarkdownMessage } from '@/components/dashboard/dashboard/assistant/MarkdownMessage'
import type { AssistantAttachment, AssistantMessage, AssistantToolCall } from '@/types/assistant'
import { formatDistanceToNow } from 'date-fns'
import { Loader2, PlusIcon, Trash2, ChevronDown, ChevronRight, Search, Pencil, MessagesSquare, ShieldAlert, Copy, Check, MoreHorizontal, RotateCcw } from 'lucide-react'
import { t } from '@/lib/i18n'
import {
  assistantConversationMenuManager,
  ASSISTANT_SIDEBAR_MAX_WIDTH,
  ASSISTANT_SIDEBAR_MIN_WIDTH,
} from '@/components/dashboard/dashboard/managers/AssistantConversationMenuManager'
import { ChatInputContainer } from '@/components/dashboard/dashboard/assistant/ChatInputContainer'
import SmallTicketPill, { SmallTicketPillTicket } from '@/components/dashboard/dashboard/assistant/SmallTicketPill'
import SmallMissionPill, { SmallMissionPillData } from '@/components/dashboard/dashboard/assistant/SmallMissionPill'
import type { AgentTaskState, TicketFlowPillState, TicketFlowStage, TicketOrigin } from '@/types/dashboard'
import TicketDetailDialog from '@/components/dashboard/dashboard/TicketDetailDialog'
import TicketTimelineManager from '@/components/dashboard/dashboard/managers/TicketTimelineManager'
import { ticketPreviewManager } from '@/components/dashboard/dashboard/managers/TicketPreviewManager'
import { useWebSocketContext } from '@/contexts/WebSocketContext'
import { dashboardApi } from '@/lib/api'
import { groupModelsByEnabled, normalizeAvailableModels, type ModelInfo } from '@/components/dashboard/dashboard/modelUtils'
import ModelPresetSelect from '@/components/dashboard/dashboard/ModelPresetSelect'
import { notificationManager } from '@/components/dashboard/dashboard/managers/NotificationManager'

const useAssistantSnapshot = () =>
  useSyncExternalStore(
    (listener) => assistantManager.subscribe(listener),
    () => assistantManager.getSnapshot(),
  )

type JsonRecord = Record<string, unknown>
type ToolApprovalOutcome = { approved: boolean; result?: unknown }
type ToolApprovalAction = 'approve' | 'reject'
type SidebarResizeState = {
  pointerId: number
  startWidth: number
  startX: number
  width: number
}

const CREATE_TICKET_TOOL_NAME = 'create_ticket'

const buildToolApprovalKey = (conversationId: number, toolCallId: string): string =>
  `${conversationId}:${toolCallId}`

const toolCallRequiresConfirmation = (
  call: AssistantToolCall,
  approvalOutcome: ToolApprovalOutcome | null | undefined,
): boolean => {
  const result = call.result as Record<string, unknown> | null | undefined
  return result?.requires_confirmation === true && approvalOutcome == null
}

const isJsonRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const getStringProp = (obj: JsonRecord | null | undefined, key: string): string | undefined => {
  if (!obj) {
    return undefined
  }
  const value = obj[key]
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

const ensureAssistantTicketId = (value?: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  if (!trimmed) {
    return undefined
  }
  return trimmed.startsWith('assistant-') ? trimmed : `assistant-${trimmed}`
}

const normalizeTicketSummary = (summary: JsonRecord, ticketId?: string): JsonRecord => {
  const normalized: JsonRecord = { ...summary }
  if (ticketId) {
    normalized.ticket_id = ticketId
    normalized.title = ticketId
  }
  normalized.source_type = 'assistant'
  return normalized
}

const normalizeCreateTicketResult = (result: JsonRecord): JsonRecord => {
  const normalized: JsonRecord = { ...result }
  const rawTicketValue = result['ticket']
  const rawTicket = isJsonRecord(rawTicketValue) ? rawTicketValue : null
  const ticketId =
    ensureAssistantTicketId(result['ticket_id']) ??
    ensureAssistantTicketId(getStringProp(rawTicket, 'ticket_id'))

  if (ticketId) {
    normalized.ticket_id = ticketId
  }

  if (rawTicket) {
    normalized.ticket = normalizeTicketSummary(rawTicket, ticketId)
  } else if (ticketId) {
    normalized.ticket = {
      ticket_id: ticketId,
      title: ticketId,
      source_type: 'assistant',
    }
  }

  return normalized
}

const VALID_PILL_STATES: TicketFlowPillState[] = [
  'unprocessed',
  'paused',
  'working',
  'waiting_approval',
  'review',
  'success',
  'failed',
  'cancelled',
]

const VALID_STAGES: TicketFlowStage[] = [
  'ingestion',
  'triage',
  'planning',
  'workflow_approval',
  'running',
  'review',
  'merge',
  'finished',
]

const stageToPillState: Record<string, TicketFlowPillState> = {
  ingestion: 'unprocessed',
  triage: 'working',
  planning: 'working',
  workflow_approval: 'waiting_approval',
  pending_approval: 'waiting_approval',
  pending_review: 'review',
  running: 'working',
  review: 'review',
  merge: 'review',
  merge_conflict: 'review',
  finished: 'success',
}

const isTicketFlowPillState = (value?: string | null): value is TicketFlowPillState =>
  Boolean(value) && VALID_PILL_STATES.includes(value as TicketFlowPillState)

const isTicketFlowStage = (value?: string | null): value is TicketFlowStage =>
  Boolean(value) && VALID_STAGES.includes(value as TicketFlowStage)

const getNumberProp = (obj: JsonRecord, key: string): number | undefined => {
  const value = obj[key]
  if (typeof value === 'number') return value
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

const getDateOrStringProp = (obj: JsonRecord, key: string): string | Date | undefined => {
  const value = obj[key]
  if (typeof value === 'string') return value
  if (value instanceof Date) return value
  return undefined
}

const parseTicketFromRecord = (record: JsonRecord): SmallTicketPillTicket | null => {
  const ticketId =
    getStringProp(record, 'ticket_id') ??
    getStringProp(record, 'ticketId')

  if (!ticketId) {
    return null
  }

  const rawStage = getStringProp(record, 'stage')
  const rawPillState =
    getStringProp(record, 'pill_state') ??
    getStringProp(record, 'pillState') ??
    getStringProp(record, 'state')

  const origin = (getStringProp(record, 'origin') as TicketOrigin | undefined) ?? undefined

  return {
    ticketId,
    title: getStringProp(record, 'title'),
    stage: isTicketFlowStage(rawStage) ? rawStage : rawStage ?? null,
    pillState: isTicketFlowPillState(rawPillState) ? rawPillState : rawPillState ?? null,
    origin,
    completedTasks: getNumberProp(record, 'completed_tasks') ?? getNumberProp(record, 'completedTasks') ?? null,
    failedTasks: getNumberProp(record, 'failed_tasks') ?? getNumberProp(record, 'failedTasks') ?? null,
    totalTasks: getNumberProp(record, 'total_tasks') ?? getNumberProp(record, 'totalTasks') ?? null,
    completedAt: getDateOrStringProp(record, 'completed_at') ?? getDateOrStringProp(record, 'completedAt') ?? null,
  }
}

const extractTicketFromResult = (result: unknown): SmallTicketPillTicket | null => {
  if (!isJsonRecord(result)) {
    return null
  }

  const fromNested = isJsonRecord(result.ticket) ? parseTicketFromRecord(result.ticket) : null
  if (fromNested) {
    return fromNested
  }

  return parseTicketFromRecord(result)
}

const extractMissionFromResult = (result: unknown): SmallMissionPillData | null => {
  if (!isJsonRecord(result)) return null
  
  // Direct mission object
  if (getStringProp(result, 'mission_id') && getStringProp(result, 'goal')) {
    return {
      missionId: getStringProp(result, 'mission_id')!,
      title: getStringProp(result, 'title'),
      state: getStringProp(result, 'state'),
      goal: getStringProp(result, 'goal'),
      scope: getStringProp(result, 'scope'),
    }
  }

  // Nested mission object
  if (isJsonRecord(result.mission)) {
    const m = result.mission
    if (getStringProp(m, 'mission_id')) {
      return {
        missionId: getStringProp(m, 'mission_id')!,
        title: getStringProp(m, 'title'),
        state: getStringProp(m, 'state'),
        goal: getStringProp(m, 'goal'),
        scope: getStringProp(m, 'scope'),
      }
    }
  }

  return null
}

const derivePillStateFromStageOrState = (
  stage?: TicketFlowStage | string | null,
  state?: AgentTaskState | string | null,
): TicketFlowPillState => {
  const normalizedState = typeof state === 'string' ? state.toLowerCase() : null
  if (normalizedState === 'failed') return 'failed'
  if (normalizedState === 'cancelled') return 'cancelled'
  if (normalizedState === 'completed') return 'success'
  if (normalizedState === 'pending_approval') return 'waiting_approval'
  if (normalizedState === 'queued' || normalizedState === 'blocked' || normalizedState === 'waiting') return 'paused'
  if (normalizedState === 'pending_review' || normalizedState === 'review') return 'review'
  if (normalizedState === 'running' || normalizedState === 'retrying') return 'working'

  if (stage && stageToPillState[stage]) {
    return stageToPillState[stage]
  }
  return 'unprocessed'
}

const getToolResultForDisplay = (
  toolName: string,
  result: unknown,
): unknown => {
  if (!isJsonRecord(result)) {
    return result ?? undefined
  }
  if (toolName !== CREATE_TICKET_TOOL_NAME) {
    return result
  }
  return normalizeCreateTicketResult(result)
}

export interface AssistantPanelProps {
  isAdmin?: boolean
}

export const AssistantPanel: React.FC<AssistantPanelProps> = ({ isAdmin = false }) => {
  const navigate = useNavigate()
  const snapshot = useAssistantSnapshot()
  const [availablePresets, setAvailablePresets] = useState<ModelInfo[]>([])
  const [defaultPresetId, setDefaultPresetId] = useState('')
  const [localInput, setLocalInput] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [conversationToDelete, setConversationToDelete] = useState<number | null>(null)
  const [editingConversationId, setEditingConversationId] = useState<number | null>(null)
  const [editingTitle, setEditingTitle] = useState('')
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null)
  const [editingMessageContent, setEditingMessageContent] = useState('')
  const [relatedTicketsOpen, setRelatedTicketsOpen] = useState(false)
  const [ticketDialogId, setTicketDialogId] = useState<string | null>(null)
  const [ticketDialogOpen, setTicketDialogOpen] = useState(false)
  const [toolApprovalOutcomes, setToolApprovalOutcomes] = useState<Record<string, ToolApprovalOutcome>>({})
  const [toolApprovalInFlight, setToolApprovalInFlight] = useState<Record<string, ToolApprovalAction>>({})
  const { subscribe } = useWebSocketContext()
  const deleteButtonRef = React.useRef<HTMLButtonElement>(null)
  const notifiedApprovalKeysRef = React.useRef<Set<string>>(new Set())
  const sidebarRef = React.useRef<HTMLDivElement>(null)
  const sidebarResizeRef = React.useRef<SidebarResizeState | null>(null)
  const conversationMenuState = useSyncExternalStore(
    (listener) => assistantConversationMenuManager.subscribe(listener),
    () => assistantConversationMenuManager.getState(),
    () => assistantConversationMenuManager.getState(),
  )
  const handleConversationMenuOpenChange = React.useCallback((open: boolean) => {
    assistantConversationMenuManager.setOpen(open)
  }, [])
  const closeConversationMenu = React.useCallback(() => {
    assistantConversationMenuManager.close()
  }, [])

  const applySidebarWidth = useCallback((width: number): number => {
    const sidebarWidth = assistantConversationMenuManager.clampSidebarWidth(width)
    sidebarRef.current?.style.setProperty('width', `${sidebarWidth}px`)
    return sidebarWidth
  }, [])

  const handleSidebarResizeStart = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return
    }
    const visibleWidth = sidebarRef.current?.getBoundingClientRect().width
    const startWidth = assistantConversationMenuManager.clampSidebarWidth(
      visibleWidth || conversationMenuState.sidebarWidth,
    )
    sidebarResizeRef.current = {
      pointerId: event.pointerId,
      startWidth,
      startX: event.clientX,
      width: startWidth,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    event.preventDefault()
  }, [conversationMenuState.sidebarWidth])

  const handleSidebarResizeMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const resizeState = sidebarResizeRef.current
    if (!resizeState || resizeState.pointerId !== event.pointerId) {
      return
    }
    const width = applySidebarWidth(resizeState.startWidth + event.clientX - resizeState.startX)
    resizeState.width = width
    event.currentTarget.setAttribute('aria-valuenow', String(width))
  }, [applySidebarWidth])

  const handleSidebarResizeEnd = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const resizeState = sidebarResizeRef.current
    if (!resizeState || resizeState.pointerId !== event.pointerId) {
      return
    }
    sidebarResizeRef.current = null
    assistantConversationMenuManager.setSidebarWidth(resizeState.width)
  }, [])

  const handleSidebarResizeCancel = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const resizeState = sidebarResizeRef.current
    if (!resizeState || resizeState.pointerId !== event.pointerId) {
      return
    }
    sidebarResizeRef.current = null
    const sidebarWidth = applySidebarWidth(conversationMenuState.sidebarWidth)
    event.currentTarget.setAttribute('aria-valuenow', String(sidebarWidth))
  }, [applySidebarWidth, conversationMenuState.sidebarWidth])

  const handleSidebarResizeKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    let width: number | null = null
    if (event.key === 'ArrowLeft') {
      width = conversationMenuState.sidebarWidth - 16
    } else if (event.key === 'ArrowRight') {
      width = conversationMenuState.sidebarWidth + 16
    } else if (event.key === 'Home') {
      width = ASSISTANT_SIDEBAR_MIN_WIDTH
    } else if (event.key === 'End') {
      width = ASSISTANT_SIDEBAR_MAX_WIDTH
    }
    if (width === null) {
      return
    }
    event.preventDefault()
    assistantConversationMenuManager.setSidebarWidth(width)
  }, [conversationMenuState.sidebarWidth])

  useEffect(() => {
    void assistantManager.loadConversations()
    return () => assistantManager.cancelStream()
  }, [])

  useEffect(() => {
    const fetchAvailablePresets = async () => {
      try {
        const response = await dashboardApi.getAvailableModels()
        const modelsData = response.data?.models || []
        const preferredDefault = typeof response.data?.default_model === 'string' ? response.data.default_model : ''
        const mapped = normalizeAvailableModels(modelsData)
        setAvailablePresets(mapped)
        setDefaultPresetId(preferredDefault)
      } catch (error) {
        console.error('Failed to fetch available presets for assistant selector', error)
      }
    }
    void fetchAvailablePresets()
  }, [])

  useEffect(() => {
    setLocalInput(snapshot.input)
  }, [snapshot.input])

  useEffect(() => {
    if (deleteDialogOpen && deleteButtonRef.current) {
      // Small delay to ensure the dialog is fully rendered
      setTimeout(() => {
        deleteButtonRef.current?.focus()
      }, 0)
    }
  }, [deleteDialogOpen])

  const getToolApprovalOutcome = useCallback((conversationId?: number, toolCallId?: string) => {
    if (!conversationId || !toolCallId) return null
    return toolApprovalOutcomes[buildToolApprovalKey(conversationId, toolCallId)] ?? null
  }, [toolApprovalOutcomes])

  const getToolApprovalAction = useCallback((conversationId?: number, toolCallId?: string) => {
    if (!conversationId || !toolCallId) return null
    return toolApprovalInFlight[buildToolApprovalKey(conversationId, toolCallId)] ?? null
  }, [toolApprovalInFlight])

  useEffect(() => {
    const conversationId = snapshot.selectedConversationId
    if (!conversationId) {
      return
    }

    for (const message of snapshot.messages) {
      const toolCalls = message.toolCalls ?? []
      for (const call of toolCalls) {
        const approvalOutcome = getToolApprovalOutcome(conversationId, call.id)
        if (!toolCallRequiresConfirmation(call, approvalOutcome)) {
          continue
        }

        const key = `${snapshot.conversationScope}:${conversationId}:${call.id}`
        if (notifiedApprovalKeysRef.current.has(key)) {
          continue
        }

        notifiedApprovalKeysRef.current.add(key)
        notificationManager.showAssistantApprovalNotification({
          conversationId,
          toolCallId: call.id,
          scope: snapshot.conversationScope,
          toolName: call.tool,
        })
      }
    }
  }, [
    snapshot.selectedConversationId,
    snapshot.conversationScope,
    snapshot.messages,
    getToolApprovalOutcome,
  ])

  const performToolApprovalAction = useCallback(async (
    conversationId: number,
    toolCallId: string,
    action: ToolApprovalAction,
  ) => {
    const key = buildToolApprovalKey(conversationId, toolCallId)
    if (toolApprovalInFlight[key]) {
      return
    }

    setToolApprovalInFlight((prev) => ({ ...prev, [key]: action }))
    try {
      const endpoint =
        action === 'approve'
          ? `/api/assistant/conversations/${conversationId}/approve-tool`
          : `/api/assistant/conversations/${conversationId}/reject-tool`
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool_call_id: toolCallId }),
      })
      if (!response.ok) {
        throw new Error(`Failed to ${action} tool call`)
      }
      const data = await response.json()
      setToolApprovalOutcomes((prev) => ({
        ...prev,
        [key]: {
          approved: action === 'approve',
          result: data.result,
        },
      }))
    } catch (error) {
      console.error(`Failed to ${action} tool:`, error)
      throw error
    } finally {
      setToolApprovalInFlight((prev) => {
        const next = { ...prev }
        delete next[key]
        return next
      })
    }
  }, [toolApprovalInFlight])

  const handleApproveToolCall = useCallback(async (conversationId: number, toolCallId: string) => {
    await performToolApprovalAction(conversationId, toolCallId, 'approve')
  }, [performToolApprovalAction])

  const handleRejectToolCall = useCallback(async (conversationId: number, toolCallId: string) => {
    await performToolApprovalAction(conversationId, toolCallId, 'reject')
  }, [performToolApprovalAction])

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    assistantManager.setInput(localInput)
    void assistantManager.sendMessage()
    setLocalInput('') // Clear the local input immediately
    assistantManager.setInput('')
    assistantManager.clearAttachments()
  }

  const handleInputChange = (value: string) => {
    setLocalInput(value)
    assistantManager.setInput(value)
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      if ((localInput.trim() || snapshot.attachments.length > 0) && !snapshot.isStreaming) {
        handleSubmit(event as any)
      }
    }
  }

  const handleNewConversation = () => {
    assistantManager.cancelStream()
    setLocalInput('')
    assistantManager.clearAttachments()
    void assistantManager.selectConversation(null)
    closeConversationMenu()
  }

  const handleScopeChange = (scope: 'assistant' | 'overseer') => {
    assistantManager.cancelStream()
    setLocalInput('')
    assistantManager.clearAttachments()
    void assistantManager.setConversationScope(scope)
  }

  const handleRunOverseerNow = () => {
    assistantManager.cancelStream()
    setLocalInput('')
    assistantManager.clearAttachments()
    void assistantManager.runOverseerNow()
  }

  const handleModelChange = (modelId: string) => {
    if (modelId === snapshot.selectedModel) return
    assistantManager.setSelectedModel(modelId)
  }

  const handleSelectConversation = (conversationId: number) => {
    assistantManager.cancelStream()
    setLocalInput('')
    assistantManager.clearAttachments()
    void assistantManager.selectConversation(conversationId)
    closeConversationMenu()
  }

  const handleImagesAdded = useCallback(async (files: File[]) => {
    if (!files.length) return
    const buildAttachment = (file: File): Promise<AssistantAttachment | null> =>
      new Promise((resolve) => {
        if (!file.type.startsWith('image/')) {
          resolve(null)
          return
        }
        const reader = new FileReader()
        reader.onload = () => {
          const dataUrl = typeof reader.result === 'string' ? reader.result : ''
          resolve({
            id: crypto.randomUUID(),
            name: file.name || 'image',
            mimeType: file.type,
            dataUrl,
            size: file.size,
          })
        }
        reader.onerror = () => resolve(null)
        reader.readAsDataURL(file)
      })

    const attachments = (await Promise.all(files.map(buildAttachment))).filter(
      (item): item is AssistantAttachment => Boolean(item),
    )
    if (attachments.length) {
      assistantManager.addAttachments(attachments)
    }
  }, [])

  const handleRemoveAttachment = useCallback((id: string) => {
    assistantManager.removeAttachment(id)
  }, [])

  const handleDeleteConversation = (conversationId: number) => {
    setConversationToDelete(conversationId)
    closeConversationMenu()
    setDeleteDialogOpen(true)
  }

  const confirmDeleteConversation = () => {
    if (conversationToDelete !== null) {
      assistantManager.cancelStream()
      void assistantManager.deleteConversation(conversationToDelete)
      setDeleteDialogOpen(false)
      setConversationToDelete(null)
    }
  }

  const handleEditConversation = (conversationId: number, currentTitle: string, event: React.MouseEvent) => {
    event.stopPropagation()
    setEditingConversationId(conversationId)
    setEditingTitle(currentTitle || '')
  }

  const handleSaveTitle = async () => {
    if (editingConversationId !== null && editingTitle.trim()) {
      try {
        await assistantManager.updateConversationTitle(editingConversationId, editingTitle.trim())
        setEditingConversationId(null)
        setEditingTitle('')
      } catch (error) {
        console.error('Failed to update conversation title:', error)
        // Keep editing state so user can try again
      }
    }
  }

  const handleCancelEdit = () => {
    setEditingConversationId(null)
    setEditingTitle('')
  }

  const handleTitleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      handleSaveTitle()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      handleCancelEdit()
    }
  }

  const handleEditMessage = (messageId: string, content: string) => {
    setEditingMessageId(messageId)
    setEditingMessageContent(content)
  }

  const handleEditContentChange = (messageId: string, content: string) => {
    setEditingMessageContent(content)
  }

  const handleSaveMessageEdit = async () => {
    if (editingMessageId && editingMessageContent.trim() && snapshot.selectedConversationId) {
      try {
        await assistantManager.editMessage(snapshot.selectedConversationId, editingMessageId, editingMessageContent.trim())
        setEditingMessageId(null)
        setEditingMessageContent('')
      } catch (error) {
        console.error('Failed to edit message:', error)
        // Keep editing state so user can try again
      }
    }
  }

  const handleResendMessage = (messageId: string, content: string) => {
    if (!snapshot.selectedConversationId || snapshot.isStreaming || snapshot.resendState) {
      return
    }
    const trimmed = content.trim()
    if (!trimmed) {
      return
    }
    setEditingMessageId(null)
    setEditingMessageContent('')
    void assistantManager.resendMessage(snapshot.selectedConversationId, messageId, trimmed, true)
  }

  const handleCancelMessageEdit = () => {
    setEditingMessageId(null)
    setEditingMessageContent('')
  }

  const handleMessageKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      handleSaveMessageEdit()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      handleCancelMessageEdit()
    }
  }

  const handleSendButtonClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    if (snapshot.isStreaming) {
      // Stop generation
      void assistantManager.cancelGeneration()
    } else if (isSelectedConversationStuck) {
      // Reset stuck conversation status
      if (snapshot.selectedConversationId) {
        void handleResetConversationStatus(snapshot.selectedConversationId)
      }
    } else if (localInput.trim()) {
      // Send message
      handleSubmit(event as any)
    }
  }

  const filteredConversations = useMemo(() => {
    if (!searchQuery.trim()) {
      return snapshot.conversations
    }
    const query = searchQuery.toLowerCase()
    return snapshot.conversations.filter(conv =>
      conv.title?.toLowerCase().includes(query)
    )
  }, [snapshot.conversations, searchQuery])

  const conversationMenuButtonLabel = t('assistant.conversations.menu.open', {}, 'Open conversations menu')

  const groupedPresets = useMemo(() => groupModelsByEnabled(availablePresets, isAdmin), [availablePresets, isAdmin])

  const selectablePresetOptions = isAdmin ? groupedPresets.all : groupedPresets.enabled

  useEffect(() => {
    const pool = selectablePresetOptions
    if (!pool.length) {
      assistantManager.setSelectedModel('')
      return
    }
    const hasCurrentSelection = pool.some((option) => option.id === snapshot.selectedModel)
    if (hasCurrentSelection) {
      return
    }
    if (defaultPresetId && pool.some((option) => option.id === defaultPresetId)) {
      assistantManager.setSelectedModel(defaultPresetId)
      return
    }
    assistantManager.setSelectedModel(pool[0].id)
  }, [defaultPresetId, selectablePresetOptions, snapshot.selectedModel])

  const relatedTickets = useMemo(() => {
    const seen = new Set<string>()
    const items: SmallTicketPillTicket[] = []

    snapshot.messages.forEach((message) => {
      message.toolCalls?.forEach((call) => {
        const ticket =
          extractTicketFromResult(call.result) ??
          extractTicketFromResult(call.arguments)
        if (ticket && !seen.has(ticket.ticketId)) {
          seen.add(ticket.ticketId)
          items.push(ticket)
        }
      })
    })

    return items
  }, [snapshot.messages])

  const ticketPreviewSnapshot = useSyncExternalStore(
    (listener) => ticketPreviewManager.subscribe(listener),
    () => ticketPreviewManager.getSnapshot(),
  )

  const trackedTicketIds = useMemo(() => Array.from(new Set(relatedTickets.map((t) => t.ticketId))), [relatedTickets])
  const trackedTicketKey = useMemo(() => trackedTicketIds.slice().sort().join(','), [trackedTicketIds])

  useEffect(() => {
    if (!trackedTicketKey) return
    trackedTicketIds.forEach((ticketId) => {
      void ticketPreviewManager.ensureTicket(ticketId)
    })
  }, [trackedTicketKey])

  const relatedTicketsForDisplay = useMemo(() => {
    return relatedTickets.map((ticket) => {
      const preview = ticketPreviewSnapshot.tickets.get(ticket.ticketId)
      const stage = preview?.stage ?? ticket.stage ?? null
      const pillState = derivePillStateFromStageOrState(stage, preview?.state ?? ticket.pillState)
      return {
        ...ticket,
        title: preview?.title ?? ticket.title,
        stage,
        pillState,
      }
    })
  }, [relatedTickets, ticketPreviewSnapshot])

  useEffect(() => {
    if (!trackedTicketKey) return
    const tracked = new Set(trackedTicketIds)
    const unsubscribe = subscribe((payload) => {
      const messageType = typeof payload?.type === 'string' ? payload.type : ''
      const ticketId = payload?.data?.ticket_id
      if (!ticketId || !tracked.has(ticketId)) return
      if (messageType.startsWith('ticket_') || messageType === 'ticket_update' || messageType === 'agent_task_update') {
        void ticketPreviewManager.refreshTicket(ticketId)
      }
    })
    return () => {
      unsubscribe()
    }
  }, [subscribe, trackedTicketKey])
  const timelineManager = useMemo(() => new TicketTimelineManager(), [])

  const handleOpenTicketDialog = (ticketId: string) => {
    // Basic detection of mission IDs to navigate instead of opening ticket dialog
    if (ticketId.startsWith('mission-')) {
      navigate(`/dashboard/missions/${ticketId}`)
      return
    }
    setTicketDialogId(ticketId)
    setTicketDialogOpen(true)
  }

  const handleCloseTicketDialog = () => {
    setTicketDialogOpen(false)
  }

  const handleRefreshTickets = useCallback(() => {
    void assistantManager.loadConversations()
  }, [])

  const handleResetConversationStatus = useCallback(async (conversationId: number) => {
    const success = await assistantManager.resetConversationStatus(conversationId)
    if (success) {
      // Reload conversations to get updated status
      void assistantManager.loadConversations()
    }
  }, [])

  const handleCopyConversationDebug = useCallback((conversationId: number) => {
    void assistantManager.copyConversationDebugJson(conversationId)
  }, [])

  const getFallbackTasksForWorkflow = useCallback(() => [], [])

  // Detect stuck conversations after a grace period to avoid false positives during transient disconnects.
  const getStuckConversations = useMemo(() => {
    const now = new Date()
    const ninetySecondsAgo = new Date(now.getTime() - 90 * 1000)
    const fiveMinutesAgo = new Date(now.getTime() - 5 * 60 * 1000) // 5 minutes ago

    return snapshot.conversations.filter(conv => {
      // Background conversations are considered stuck only if they have not updated recently.
      if (
        conv.generationStatus === 'generating' &&
        snapshot.selectedConversationId !== conv.id &&
        new Date(conv.updatedAt) < ninetySecondsAgo
      ) {
        return true
      }

      // Long-lived generating/error states are always considered stuck.
      if (
        (conv.generationStatus === 'generating' || conv.generationStatus === 'error') &&
        new Date(conv.updatedAt) < fiveMinutesAgo &&
        snapshot.selectedConversationId !== conv.id
      ) {
        return true
      }

      return false
    })
  }, [snapshot.conversations, snapshot.selectedConversationId])

  // Check if the currently selected conversation is stuck
  const isSelectedConversationStuck = useMemo(() => {
    if (!snapshot.selectedConversationId) return false

    const selectedConv = snapshot.conversations.find(conv => conv.id === snapshot.selectedConversationId)
    if (!selectedConv) return false

    const now = new Date()
    const ninetySecondsAgo = new Date(now.getTime() - 90 * 1000)
    const fiveMinutesAgo = new Date(now.getTime() - 5 * 60 * 1000)

    // Selected conversation is stuck if local streaming is disconnected for >90s, or state is stale for >5m.
    return (
      (selectedConv.generationStatus === 'generating' &&
        !snapshot.isStreaming &&
        new Date(selectedConv.updatedAt) < ninetySecondsAgo) ||
      ((selectedConv.generationStatus === 'generating' || selectedConv.generationStatus === 'error') &&
        new Date(selectedConv.updatedAt) < fiveMinutesAgo)
    )
  }, [snapshot.selectedConversationId, snapshot.conversations, snapshot.isStreaming])

  const sendButtonLabel = snapshot.isStreaming
    ? t('assistant.input.stop', {}, 'Stop generation')
    : isSelectedConversationStuck
    ? t('assistant.input.reset', {}, 'Reset status')
    : t('assistant.input.send', {}, 'Send message')

  const isOverseerScope = snapshot.conversationScope === 'overseer'

  const renderConversationList = (variant: 'desktop' | 'mobile' = 'desktop') => (
    <div
      className={cn(
        'ConversationList flex h-full min-h-0 flex-col bg-muted/30 overflow-y-auto',
        variant === 'desktop'
          ? 'w-full flex-shrink-0 border-r border-border'
          : 'w-full border-0 p-4',
      )}
    >
      <div className="px-3 pb-2 pt-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t('assistant.conversations.title', {}, 'Conversations')}
        </p>
        <ButtonGroup
          type="single"
          value={snapshot.conversationScope}
          onValueChange={(scope) => {
            if (scope === 'assistant' || scope === 'overseer') {
              handleScopeChange(scope)
            }
          }}
          className="mt-1.5 gap-0.5 p-0.5"
        >
          <ButtonGroupItem value="assistant" className="h-8 px-3 text-sm">
            {t('assistant.scope.kami', {}, 'Kami')}
          </ButtonGroupItem>
          <ButtonGroupItem value="overseer" className="h-8 px-3 text-sm">
            {t('assistant.scope.overseer', {}, 'Overseer')}
          </ButtonGroupItem>
        </ButtonGroup>
      </div>
      <div className="flex items-center gap-2 px-3 pb-2">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
          <Input
            type="text"
            placeholder={t('assistant.search.placeholder', {}, 'Search conversations...')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-9"
          />
        </div>
        {isOverseerScope ? (
          <Button
            onClick={handleRunOverseerNow}
            size="sm"
            variant="outline"
            className="gap-1"
            disabled={snapshot.isStreaming}
          >
            <ShieldAlert className="size-4" />
            {t('assistant.overseer.run_now', {}, 'Run now')}
          </Button>
        ) : null}
        <Button onClick={handleNewConversation} size="icon" variant="outline">
          <PlusIcon className="size-4" />
        </Button>
      </div>
      <div className="px-3 pb-3">
        <ModelPresetSelect
          value={snapshot.selectedModel ?? ''}
          onChange={handleModelChange}
          models={availablePresets}
          isAdmin={isAdmin}
        />
      </div>
      <div className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="flex min-h-0 flex-1 flex-col space-y-1.5">
          {filteredConversations.map((conversation) => {
            const isActive = snapshot.selectedConversationId === conversation.id
            const isEditing = editingConversationId === conversation.id
            const isGenerating = conversation.generationStatus === 'generating'
            const isStuck = getStuckConversations.some(stuck => stuck.id === conversation.id)
            return (
              <div
                key={conversation.id}
                className={cn(
                  'group relative rounded-md border border-transparent px-3 py-2 transition-colors',
                  isActive ? 'bg-primary text-primary-foreground' :
                  isStuck ? 'bg-destructive/5 border-destructive/20 hover:bg-destructive/10' :
                  'hover:bg-muted',
                )}
              >
                {isEditing ? (
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={editingTitle}
                      onChange={(e) => setEditingTitle(e.target.value)}
                      onKeyDown={handleTitleKeyDown}
                      className="flex-1 border-none bg-transparent p-0 text-sm outline-none focus:ring-0"
                      placeholder={t('assistant.conversations.edit_placeholder', {}, 'Enter conversation title...')}
                      autoFocus
                    />
                    <button
                      onClick={handleSaveTitle}
                      className="text-green-600 hover:text-green-700"
                      type="button"
                    >
                      ✓
                    </button>
                    <button
                      onClick={handleCancelEdit}
                      className="text-muted-foreground hover:text-foreground"
                      type="button"
                    >
                      ✕
                    </button>
                  </div>
                ) : (
                  <button
                    className="w-full text-left"
                    onClick={() => handleSelectConversation(conversation.id)}
                    type="button"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-medium">
                          {conversation.title || t('assistant.conversations.untitled', {}, 'Untitled conversation')}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {formatDistanceToNow(new Date(conversation.lastMessageAt), { addSuffix: true })}
                        </div>
                      </div>
                      {isGenerating ? (
                        <Loader2
                          className={cn(
                            'size-4 animate-spin',
                            isActive ? 'text-primary-foreground' : 'text-primary',
                          )}
                          aria-label={t('assistant.conversations.processing', {}, 'Processing')}
                        />
                      ) : isStuck ? (
                        <div className="flex items-center gap-1 text-xs text-destructive">
                          <span>⚠</span>
                          <span>{t('assistant.conversations.stuck', {}, 'Stuck')}</span>
                        </div>
                      ) : null}
                    </div>
                  </button>
                )}
                {!isEditing && (
                  <div className="absolute right-2 top-1/2 flex -translate-y-1/2 gap-0 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                    {isStuck && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleResetConversationStatus(conversation.id)
                        }}
                        className="rounded p-1 transition-colors hover:bg-orange-500/10 hover:text-orange-600"
                        type="button"
                        title={t('assistant.conversations.reset_status', {}, 'Reset stuck status')}
                      >
                        <span className="text-xs">↻</span>
                      </button>
                    )}
                    <button
                      onClick={(e) => handleEditConversation(conversation.id, conversation.title || '', e)}
                      className="rounded p-1 transition-colors hover:bg-primary/10 hover:text-primary"
                      type="button"
                    >
                      <Pencil className="size-4" />
                    </button>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-6 rounded p-1 hover:bg-muted"
                          aria-label={t('assistant.conversations.actions', {}, 'Conversation actions')}
                        >
                          <MoreHorizontal className="size-4" aria-hidden="true" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-52">
                        <DropdownMenuItem onSelect={() => handleCopyConversationDebug(conversation.id)}>
                          <Copy className="mr-2 size-4" aria-hidden="true" />
                          {t('assistant.debug.copy', {}, 'Copy debug JSON')}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          className="text-destructive focus:text-destructive"
                          onSelect={() => handleDeleteConversation(conversation.id)}
                        >
                          <Trash2 className="mr-2 size-4" aria-hidden="true" />
                          {t('assistant.delete.confirm', {}, 'Delete')}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                )}
              </div>
            )
          })}
          {filteredConversations.length === 0 && !snapshot.isLoading ? (
            <p className="text-sm text-muted-foreground">
              {searchQuery.trim()
                ? t('assistant.search.empty', {}, 'No matching conversations.')
                : t('assistant.conversations.empty', {}, 'No conversations yet.')}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  )

  return (
    <>
      <div className="relative flex h-full w-full flex-1 flex-col gap-4">
        <div className="pointer-events-none absolute left-2 top-2 z-20 lg:hidden">
          <Sheet open={conversationMenuState.isOpen} onOpenChange={handleConversationMenuOpenChange}>
            <SheetTrigger asChild>
              <Button
                variant="outline"
                size="icon"
                aria-label={conversationMenuButtonLabel}
                className="pointer-events-auto bg-background/80 backdrop-blur"
              >
                <MessagesSquare className="h-4 w-4" />
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="flex h-full w-full max-w-xs flex-col bg-background p-0">
              <SheetHeader className="p-4 border-b">
                <SheetTitle>Conversations</SheetTitle>
                <SheetDescription>Select and manage conversations</SheetDescription>
              </SheetHeader>
              <div className="flex-1 overflow-hidden">
                {renderConversationList('mobile')}
              </div>
            </SheetContent>
          </Sheet>
        </div>
        <div className="flex h-full min-h-0 w-full gap-4 overflow-hidden lg:gap-6">
          <div
            ref={sidebarRef}
            className="relative hidden h-full min-h-0 shrink-0 lg:flex"
            style={{ width: `${sidebarResizeRef.current?.width ?? conversationMenuState.sidebarWidth}px` }}
          >
            {renderConversationList('desktop')}
            <div
              role="separator"
              aria-label={t('assistant.conversations.resize_sidebar', {}, 'Resize conversations sidebar')}
              aria-orientation="vertical"
              aria-valuemin={ASSISTANT_SIDEBAR_MIN_WIDTH}
              aria-valuemax={ASSISTANT_SIDEBAR_MAX_WIDTH}
              aria-valuenow={conversationMenuState.sidebarWidth}
              aria-valuetext={`${conversationMenuState.sidebarWidth}px`}
              tabIndex={0}
              className="absolute -right-2 top-0 z-10 h-full w-4 cursor-col-resize touch-none outline-none focus-visible:bg-primary/20"
              onKeyDown={handleSidebarResizeKeyDown}
              onPointerCancel={handleSidebarResizeCancel}
              onPointerDown={handleSidebarResizeStart}
              onPointerMove={handleSidebarResizeMove}
              onPointerUp={handleSidebarResizeEnd}
            />
          </div>
          <section className="ConversationContainer flex h-full min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden">
            <div className="flex h-full min-h-0 flex-1 flex-col">
              <div className="flex-1 overflow-y-auto">
                <Conversation className="min-h-0">
                    <ConversationContent className="min-h-0">
                {snapshot.messages.map((message) => (
                  <AssistantMessageItem
                    key={message.id}
                    message={message}
                    conversationId={snapshot.selectedConversationId ?? undefined}
                    isEditing={editingMessageId === message.id}
                    editingContent={editingMessageId === message.id ? editingMessageContent : ''}
                    resendPhase={snapshot.resendState?.messageId === message.id ? snapshot.resendState.phase : null}
                    onEdit={handleEditMessage}
                    onEditContent={handleEditContentChange}
                    onSave={handleSaveMessageEdit}
                    onCancel={handleCancelMessageEdit}
                    onResend={handleResendMessage}
                    onKeyDown={handleMessageKeyDown}
                    onSelectTicket={handleOpenTicketDialog}
                    getToolApprovalOutcome={getToolApprovalOutcome}
                    getToolApprovalAction={getToolApprovalAction}
                    onApproveToolCall={handleApproveToolCall}
                    onRejectToolCall={handleRejectToolCall}
                  />
                ))}
                {snapshot.isThinking ? (
                  <div className="flex items-center gap-2 px-4 py-3 text-muted-foreground">
                    <div className="flex space-x-1">
                      <div className="h-2 w-2 animate-bounce rounded-full bg-current" style={{ animationDelay: '0ms' }}></div>
                      <div className="h-2 w-2 animate-bounce rounded-full bg-current" style={{ animationDelay: '150ms' }}></div>
                      <div className="h-2 w-2 animate-bounce rounded-full bg-current" style={{ animationDelay: '300ms' }}></div>
                    </div>
                  </div>
                ) : null}
                {snapshot.isLoading && snapshot.messages.length === 0 ? (
                  <div className="flex h-full flex-1 items-center justify-center text-muted-foreground">
                    <Loader2 className="mr-2 size-4 animate-spin" />
                    {t('assistant.loading', {}, 'Loading conversation...')}
                  </div>
                ) : null}
                {snapshot.error ? (
                  <div className="mx-4 my-2 rounded-md border border-destructive/50 bg-destructive/10 p-3">
                    <p className="mb-2 text-sm font-semibold text-destructive">Error</p>
                    <pre className="whitespace-pre-wrap break-words font-mono text-xs text-destructive">
                      {snapshot.error}
                    </pre>
                  </div>
                ) : null}
                {isSelectedConversationStuck ? (
                  <div className="mx-4 my-2 rounded-md border border-orange-500/50 bg-orange-500/10 p-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="mb-1 text-sm font-semibold text-orange-700">Conversation Stuck</p>
                        <p className="text-xs text-orange-600">
                          This conversation appears to be stuck in a generating state. Click "Reset status" to clear it.
                        </p>
                      </div>
                      <button
                        onClick={() => snapshot.selectedConversationId && void handleResetConversationStatus(snapshot.selectedConversationId)}
                        className="rounded px-3 py-1 text-xs bg-orange-600 text-white hover:bg-orange-700 transition-colors"
                        type="button"
                      >
                        Reset
                      </button>
                    </div>
                  </div>
                ) : null}
              </ConversationContent>
              <ConversationScrollButton />
            </Conversation>
              </div>
              <div className="relative">
                {/* Floating related tickets control */}
                {relatedTicketsForDisplay.length > 0 && (
                  <div className="pointer-events-none absolute bottom-[140px] right-3 z-30">
                    <div className="pointer-events-auto relative">
                      <button
                        type="button"
                        onClick={() => setRelatedTicketsOpen((open) => !open)}
                        className="inline-flex items-center gap-2 rounded-full border border-border/70 bg-background/80 px-3 py-2 text-sm font-semibold text-foreground shadow-md backdrop-blur hover:bg-background transition-colors"
                        aria-expanded={relatedTicketsOpen}
                      >
                        <span>
                          {relatedTicketsForDisplay.length}{' '}
                          {t('assistant.relatedTickets.label', {}, 'Related tickets')}
                        </span>
                        <ChevronDown
                          className={cn(
                            'h-4 w-4 transition-transform',
                            relatedTicketsOpen ? 'rotate-180' : 'rotate-0',
                          )}
                          aria-hidden="true"
                        />
                      </button>
                      {relatedTicketsOpen && (
                        <div className="absolute bottom-full right-0 mb-2 w-72 max-h-[50vh] overflow-y-auto rounded-lg border border-border/70 bg-background/95 p-3 shadow-xl space-y-2">
                          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                            {t('assistant.relatedTickets.title', {}, 'Related tickets')}
                          </div>
                          {relatedTicketsForDisplay.map((ticket) => (
                            <SmallTicketPill
                              key={ticket.ticketId}
                              ticket={ticket}
                              onSelect={handleOpenTicketDialog}
                              disableHover
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
                <ChatInputContainer
                  localInput={localInput}
                  isStreaming={snapshot.isStreaming}
                  onSubmit={handleSubmit}
                  onInputChange={handleInputChange}
                  onKeyDown={handleKeyDown}
                  onSendButtonClick={handleSendButtonClick}
                  sendButtonLabel={sendButtonLabel}
                  t={t}
                  attachments={snapshot.attachments}
                  onImagesAdded={handleImagesAdded}
                  onRemoveAttachment={handleRemoveAttachment}
                />
              </div>
            </div>
          </section>
        </div>
      </div>

    <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('assistant.delete.title', {}, 'Delete Conversation')}</DialogTitle>
          <DialogDescription>
            {t('assistant.delete.description', {}, 'This action cannot be undone. Are you sure you want to delete this conversation?')}
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center justify-end gap-2 pt-2">
          <Button variant="outline" onClick={() => setDeleteDialogOpen(false)}>
            {t('assistant.delete.cancel', {}, 'Cancel')}
          </Button>
          <Button ref={deleteButtonRef} variant="destructive" onClick={confirmDeleteConversation}>
            {t('assistant.delete.confirm', {}, 'Delete')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
    <TicketDetailDialog
      open={ticketDialogOpen}
      workflowId={ticketDialogId}
      onClose={handleCloseTicketDialog}
      onRefreshTickets={handleRefreshTickets}
      timelineManager={timelineManager}
      getFallbackTasksForWorkflow={getFallbackTasksForWorkflow}
      onClaudeLogin={() => {}}
      isClaudeLoginInProgress={false}
    />
    </>
  )
}

interface MessageItemProps {
  message: AssistantMessage
  conversationId?: number
  isEditing?: boolean
  editingContent?: string
  resendPhase?: 'preparing' | 'sending' | null
  onEdit?: (messageId: string, content: string) => void
  onEditContent?: (messageId: string, content: string) => void
  onSave?: () => void
  onCancel?: () => void
  onResend?: (messageId: string, content: string) => void
  onKeyDown?: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void
  onSelectTicket?: (ticketId: string) => void
  getToolApprovalOutcome?: (conversationId?: number, toolCallId?: string) => ToolApprovalOutcome | null
  getToolApprovalAction?: (conversationId?: number, toolCallId?: string) => ToolApprovalAction | null
  onApproveToolCall?: (conversationId: number, toolCallId: string) => Promise<void>
  onRejectToolCall?: (conversationId: number, toolCallId: string) => Promise<void>
}

const AssistantMessageItem: React.FC<MessageItemProps> = ({
  message,
  conversationId,
  isEditing = false,
  editingContent = '',
  resendPhase = null,
  onEdit,
  onEditContent,
  onSave,
  onCancel,
  onResend,
  onKeyDown,
  onSelectTicket,
  getToolApprovalOutcome,
  getToolApprovalAction,
  onApproveToolCall,
  onRejectToolCall,
}) => {
  // Skip system, tool messages - they should never be displayed to users
  if (message.role === 'tool' || message.role === 'system') {
    return null
  }

  const role: 'user' | 'assistant' = message.role === 'user' ? 'user' : 'assistant'
  const [reasoningExpanded, setReasoningExpanded] = useState(false)

  const toolCalls = message.toolCalls ?? []
  // Show tool calls when they exist, regardless of message content
  const shouldShowToolCalls = toolCalls.length > 0

  // Calculate reasoning time if available (placeholder for now)
  const reasoningTime = message.reasoning ? '41s' : null

  if (role === 'user') {
    // User messages have background styling and are aligned right
    return (
      <div className="px-4 py-3 space-y-2">
        <div className="flex justify-end">
          <div className="w-full max-w-[80%] min-w-0">
            <div className="rounded-[1.5rem] rounded-br-md bg-muted px-4 py-3 dark:bg-[hsl(var(--assistant-user-bubble))]">
              {isEditing ? (
                <textarea
                  value={editingContent}
                  onChange={(e) => onEditContent?.(message.id, e.target.value)}
                  onKeyDown={onKeyDown}
                  className="w-full bg-transparent border-none outline-none resize-y text-sm leading-relaxed min-h-[48px] max-h-80 overflow-y-auto"
                  rows={Math.max(1, editingContent.split('\n').length)}
                  autoFocus
                />
              ) : (
                <p className="whitespace-pre-wrap text-sm leading-relaxed">{message.content}</p>
              )}
            </div>
            {!isEditing ? (
              <div className="mt-1 flex min-h-7 items-center justify-end gap-0.5 text-muted-foreground dark:text-[hsl(var(--assistant-action))]">
                {resendPhase ? (
                  <span className="mr-1 inline-flex items-center gap-1.5 text-xs" role="status" aria-live="polite">
                    <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                    {resendPhase === 'preparing'
                      ? t('assistant.message.resendPreparing', {}, 'Preparing')
                      : t('assistant.message.resendSending', {}, 'Sending')}
                  </span>
                ) : null}
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7 rounded-md hover:bg-muted dark:hover:bg-white/5 dark:hover:text-[hsl(var(--assistant-action-hover))]"
                  onClick={() => {
                    void navigator.clipboard.writeText(message.content).catch((error) => {
                      console.error('Failed to copy assistant message:', error)
                    })
                  }}
                  type="button"
                  disabled={Boolean(resendPhase)}
                  aria-label={t('assistant.message.copy', {}, 'Copy message')}
                  title={t('assistant.message.copy', {}, 'Copy message')}
                >
                  <Copy className="size-4" aria-hidden="true" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7 rounded-md hover:bg-muted dark:hover:bg-white/5 dark:hover:text-[hsl(var(--assistant-action-hover))]"
                  onClick={() => onResend?.(message.id, message.content)}
                  type="button"
                  disabled={Boolean(resendPhase)}
                  aria-label={t('assistant.message.resend', {}, 'Send again')}
                  title={t('assistant.message.resend', {}, 'Send again')}
                >
                  <RotateCcw className="size-4" aria-hidden="true" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7 rounded-md hover:bg-muted dark:hover:bg-white/5 dark:hover:text-[hsl(var(--assistant-action-hover))]"
                  onClick={() => onEdit?.(message.id, message.content)}
                  type="button"
                  disabled={Boolean(resendPhase)}
                  aria-label={t('assistant.message.edit', {}, 'Edit message')}
                  title={t('assistant.message.edit', {}, 'Edit message')}
                >
                  <Pencil className="size-4" aria-hidden="true" />
                </Button>
              </div>
            ) : null}
          </div>
        </div>
        {isEditing ? (
          <div className="flex justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={onCancel}
              type="button"
            >
              {t('common.actions.cancel', {}, 'Cancel')}
            </Button>
            <Button
              size="sm"
              onClick={() => onResend?.(message.id, editingContent)}
              type="button"
              disabled={!editingContent.trim() || Boolean(resendPhase)}
            >
              {t('assistant.message.resend', {}, 'Send again')}
            </Button>
          </div>
        ) : null}
        {shouldShowToolCalls && (
          <ToolCallsSection
            calls={toolCalls}
            conversationId={conversationId}
            onSelectTicket={onSelectTicket}
            getToolApprovalOutcome={getToolApprovalOutcome}
            getToolApprovalAction={getToolApprovalAction}
            onApproveToolCall={onApproveToolCall}
            onRejectToolCall={onRejectToolCall}
          />
        )}
      </div>
    )
  }

  return (
    <div className="px-4 py-3 space-y-2">
      {shouldShowToolCalls && (
        <ToolCallsSection
          calls={toolCalls}
          conversationId={conversationId}
          onSelectTicket={onSelectTicket}
          getToolApprovalOutcome={getToolApprovalOutcome}
          getToolApprovalAction={getToolApprovalAction}
          onApproveToolCall={onApproveToolCall}
          onRejectToolCall={onRejectToolCall}
        />
      )}

      {message.reasoning && (
        <Collapsible open={reasoningExpanded} onOpenChange={setReasoningExpanded}>
          <CollapsibleTrigger asChild>
            <button className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors">
              <span>Thought for {reasoningTime}</span>
              {reasoningExpanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-2">
            <p className="text-sm text-muted-foreground whitespace-pre-wrap">{message.reasoning}</p>
          </CollapsibleContent>
        </Collapsible>
      )}

      {message.content ? (
        <MarkdownMessage
          content={message.content}
          className="text-sm"
          onTicketClick={onSelectTicket}
        />
      ) : null}

      {message.sources && message.sources.length > 0 && (
        <div className="mt-3 rounded-md border border-muted/50 bg-muted/20 p-3">
          <div className="text-xs font-semibold text-muted-foreground mb-2">Sources</div>
          <div className="space-y-2">
            {message.sources.map((source, index) => (
              <div key={index} className="text-sm">
                <span className="font-medium">{source.title}</span>
                {source.url && (
                  <a href={source.url} target="_blank" rel="noopener noreferrer" className="ml-2 text-blue-600 hover:underline">
                    ↗
                  </a>
                )}
                {source.excerpt && (
                  <p className="text-xs text-muted-foreground mt-1">{source.excerpt}</p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

interface ToolCallPillProps {
  call: AssistantToolCall
  conversationId?: number
  variant?: 'inline' | 'stacked'
  onSelectTicket?: (ticketId: string) => void
  approvalOutcome?: ToolApprovalOutcome | null
  approvalAction?: ToolApprovalAction | null
  onApprove?: (conversationId: number, toolCallId: string) => Promise<void>
  onReject?: (conversationId: number, toolCallId: string) => Promise<void>
}

const ToolCallPill: React.FC<ToolCallPillProps> = ({
  call,
  conversationId,
  variant = 'inline',
  onSelectTicket,
  approvalOutcome = null,
  approvalAction = null,
  onApprove,
  onReject,
}) => {
  const [isExpanded, setIsExpanded] = useState(false)
  const [copied, setCopied] = useState(false)
  const displayResult = useMemo(() => getToolResultForDisplay(call.tool, call.result), [call.tool, call.result])
  const renderedResult = displayResult ?? call.result
  const isStacked = variant === 'stacked'
  const ticketSummary = useMemo(() => extractTicketFromResult(renderedResult), [renderedResult])
  const missionSummary = useMemo(() => extractMissionFromResult(renderedResult), [renderedResult])
  const copyPayload = useMemo(
    () => ({
      call: {
        id: call.id,
        tool: call.tool,
        status: call.status,
        arguments: call.arguments,
        error: call.error,
      },
      result: renderedResult ?? null,
    }),
    [call.id, call.tool, call.status, call.arguments, call.error, renderedResult],
  )

  const requiresConfirmation = useMemo(() => {
    return toolCallRequiresConfirmation(call, approvalOutcome)
  }, [call, approvalOutcome])

  const isApproving = approvalAction === 'approve'
  const isRejecting = approvalAction === 'reject'

  const handleApprove = useCallback(async () => {
    if (!conversationId || !call.id || !onApprove || isApproving || isRejecting) return
    await onApprove(conversationId, call.id)
  }, [conversationId, call.id, onApprove, isApproving, isRejecting])

  const handleReject = useCallback(async () => {
    if (!conversationId || !call.id || !onReject || isApproving || isRejecting) return
    await onReject(conversationId, call.id)
  }, [conversationId, call.id, onReject, isApproving, isRejecting])

  const handleCopyToolCall = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(copyPayload, null, 2))
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch (error) {
      console.error('Failed to copy tool call JSON:', error)
    }
  }, [copyPayload])

  const getStatusDisplay = () => {
    if (requiresConfirmation) {
      return {
        icon: <span className="text-xs">⚠</span>,
        color: 'bg-yellow-500/10 text-yellow-700 border-yellow-500/20',
        label: t('assistant.tool.status.pending', {}, 'Pending Approval')
      }
    }
    if (approvalOutcome?.approved === true) {
      return {
        icon: <span className="text-xs">✓</span>,
        color: 'bg-green-500/10 text-green-700 border-green-500/20',
        label: t('assistant.tool.status.approved', {}, 'Approved')
      }
    }
    if (approvalOutcome?.approved === false) {
      return {
        icon: <span className="text-xs">✕</span>,
        color: 'bg-red-500/10 text-red-700 border-red-500/20',
        label: t('assistant.tool.status.rejected', {}, 'Rejected')
      }
    }
    switch (call.status) {
      case 'executing':
        return {
          icon: <Loader2 className="size-3 animate-spin" />,
          color: 'bg-muted/30 text-muted-foreground border-muted/40',
          label: t('assistant.tool.status.executing', {}, 'Running')
        }
      case 'completed':
        return {
          icon: <span className="text-xs">✓</span>,
          color: 'bg-green-500/10 text-green-700 border-green-500/20',
          label: t('assistant.tool.status.completed', {}, 'Completed')
        }
      case 'error':
      case 'failed':
        return {
          icon: <span className="text-xs">✕</span>,
          color: 'bg-red-500/10 text-red-700 border-red-500/20',
          label: t('assistant.tool.status.error', {}, 'Error')
        }
      default:
        return {
          icon: null,
          color: 'bg-muted/10 text-muted-foreground border-muted/20',
          label: call.status
        }
    }
  }

  const status = getStatusDisplay()

  if (!isExpanded) {
    return (
      <button
        type="button"
        onClick={() => setIsExpanded(true)}
        className={cn(
          'inline-flex items-center gap-1 px-2 py-1 rounded-full border text-xs font-normal transition-colors hover:opacity-80',
          isStacked && 'gap-2 px-3 py-2 text-sm rounded-full',
          status.color
        )}
      >
        <span className={cn(isStacked ? 'text-xs' : 'font-mono text-[10px]')}>{call.tool}</span>
        {!isStacked && <span className="text-[10px] opacity-70">·</span>}
        {status.icon}
        {status.label && <span className="text-[10px]">{status.label}</span>}
      </button>
    )
  }

  // Expanded view - full width with clickable header
  return (
    <div className="w-full">
      <button
        type="button"
        onClick={() => setIsExpanded(false)}
        className={cn(
          'w-full flex items-center justify-between px-3 py-2 rounded-md border text-sm font-normal transition-colors hover:opacity-80 mb-2',
          status.color
        )}
      >
          <div className="flex items-center gap-2">
            <span className="font-mono">{call.tool}</span>
            <span className="opacity-70">·</span>
            {status.icon}
            {status.label && <span>{status.label}</span>}
          </div>
        <ChevronDown className="size-4" />
      </button>

            <div className="rounded-md bg-muted/20 p-3 border border-muted/30">
              <div className="flex items-center justify-between gap-2">
                <div className="font-medium text-sm">{call.tool}</div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7"
                  onClick={handleCopyToolCall}
                  title={
                    copied
                      ? t('assistant.tool.copy.copied', {}, 'Copied')
                      : t('assistant.tool.copy.label', {}, 'Copy tool call JSON')
                  }
                  aria-label={
                    copied
                      ? t('assistant.tool.copy.copied', {}, 'Copied')
                      : t('assistant.tool.copy.label', {}, 'Copy tool call JSON')
                  }
                >
                  {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                </Button>
              </div>
          <div className="mt-1 text-xs text-muted-foreground">
            Status: {t(`assistant.tool.status.${call.status}`, {}, call.status)}
          </div>
          {Object.keys(call.arguments).length > 0 && (
            <div className="mt-2">
              <div className="text-xs text-muted-foreground mb-1">Arguments:</div>
              <pre className="overflow-x-auto rounded bg-background/50 p-2 text-xs border">
                {JSON.stringify(call.arguments, null, 2)}
              </pre>
            </div>
           )}
           {requiresConfirmation && (
            <div className="mt-3 p-3 rounded-md bg-yellow-500/10 border border-yellow-500/20">
              <div className="text-sm font-medium text-yellow-800 mb-2">
                {t('assistant.tool.confirmation.title', {}, 'This action requires your approval')}
              </div>
              <div className="text-xs text-yellow-700 mb-3">
                {t('assistant.tool.confirmation.description', {}, 'Do you want to proceed with this action?')}
              </div>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="default"
                  onClick={handleApprove}
                  disabled={isApproving || isRejecting}
                  type="button"
                >
                  {isApproving ? (
                    <>
                      <Loader2 className="size-3 mr-1 animate-spin" />
                      {t('assistant.tool.confirmation.approving', {}, 'Approving...')}
                    </>
                  ) : (
                    t('assistant.tool.confirmation.approve', {}, 'Approve')
                  )}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={handleReject}
                  disabled={isApproving || isRejecting}
                  type="button"
                >
                  {isRejecting ? (
                    <>
                      <Loader2 className="size-3 mr-1 animate-spin" />
                      {t('assistant.tool.confirmation.rejecting', {}, 'Rejecting...')}
                    </>
                  ) : (
                    t('assistant.tool.confirmation.reject', {}, 'Reject')
                  )}
                </Button>
              </div>
            </div>
           )}
           {approvalOutcome && (
            <div className="mt-2 p-2 rounded bg-muted/50 border">
              <div className="text-xs text-muted-foreground mb-1">
                {approvalOutcome.approved 
                  ? t('assistant.tool.confirmation.approved_result', {}, 'Approved Result:')
                  : t('assistant.tool.confirmation.rejected_result', {}, 'Rejected:')}
              </div>
              <pre className="overflow-x-auto rounded bg-background/50 p-2 text-xs border max-h-32">
                {JSON.stringify(approvalOutcome.result, null, 2)}
              </pre>
            </div>
           )}
           {ticketSummary && (
            <div className="mt-2">
              <SmallTicketPill ticket={ticketSummary} onSelect={onSelectTicket} disableHover />
            </div>
          )}
          {missionSummary && (
            <div className="mt-2">
              <SmallMissionPill 
                mission={missionSummary} 
                onSelect={onSelectTicket} 
                disableHover 
              />
            </div>
          )}
          {renderedResult && (
            <div className="mt-2">
              <div className="text-xs text-muted-foreground mb-1">Result:</div>
              <pre className="overflow-x-auto rounded bg-background/50 p-2 text-xs border max-h-32">
                {JSON.stringify(renderedResult, null, 2)}
              </pre>
            </div>
          )}
          {call.error && (
            <div className="mt-2 p-2 rounded bg-destructive/10 border border-destructive/20">
              <p className="text-xs text-destructive font-medium">Error:</p>
              <p className="text-xs text-destructive mt-1">{call.error}</p>
            </div>
          )}
        </div>
    </div>
  )
}

interface ToolCallsSectionProps {
  calls: AssistantToolCall[]
  conversationId?: number
  onSelectTicket?: (ticketId: string) => void
  getToolApprovalOutcome?: (conversationId?: number, toolCallId?: string) => ToolApprovalOutcome | null
  getToolApprovalAction?: (conversationId?: number, toolCallId?: string) => ToolApprovalAction | null
  onApproveToolCall?: (conversationId: number, toolCallId: string) => Promise<void>
  onRejectToolCall?: (conversationId: number, toolCallId: string) => Promise<void>
}

const ToolCallsSection: React.FC<ToolCallsSectionProps> = ({
  calls,
  conversationId,
  onSelectTicket,
  getToolApprovalOutcome,
  getToolApprovalAction,
  onApproveToolCall,
  onRejectToolCall,
}) => {
  const [isApprovingAll, setIsApprovingAll] = useState(false)

  if (!calls.length) {
    return null
  }

  const pendingCalls = conversationId
    ? calls.filter((call) => {
        const outcome = getToolApprovalOutcome?.(conversationId, call.id) ?? null
        return Boolean(call.id) && toolCallRequiresConfirmation(call, outcome)
      })
    : []

  const handleApproveAll = async () => {
    if (!conversationId || !onApproveToolCall || isApprovingAll || pendingCalls.length === 0) {
      return
    }

    setIsApprovingAll(true)
    try {
      for (const call of pendingCalls) {
        if (!call.id) continue
        await onApproveToolCall(conversationId, call.id)
      }
    } finally {
      setIsApprovingAll(false)
    }
  }

  return (
    <div className="mt-2 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex items-center gap-2 rounded-full border border-border/60 bg-muted/30 px-3 py-1 text-[11px] font-normal uppercase tracking-wide text-muted-foreground">
          <span className="text-[10px]">{t('assistant.tools.called.label', {}, 'Tools called')}</span>
          <span className="text-[10px] text-muted-foreground/70">{calls.length}</span>
        </div>
        {conversationId && pendingCalls.length > 0 && onApproveToolCall ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 px-2 text-xs"
            onClick={handleApproveAll}
            disabled={isApprovingAll}
          >
            {isApprovingAll ? (
              <>
                <Loader2 className="mr-1 size-3 animate-spin" />
                {t('assistant.tool.confirmation.approving_all', {}, 'Approving all...')}
              </>
            ) : (
              t('assistant.tool.confirmation.approve_all', {}, `Approve all (${pendingCalls.length})`)
            )}
          </Button>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-1">
        {calls.map((call, index) => (
          <ToolCallPill
            key={`${call.id || 'call'}-${call.tool}-${index}`}
            call={call}
            conversationId={conversationId}
            onSelectTicket={onSelectTicket}
            approvalOutcome={conversationId ? getToolApprovalOutcome?.(conversationId, call.id) ?? null : null}
            approvalAction={conversationId ? getToolApprovalAction?.(conversationId, call.id) ?? null : null}
            onApprove={onApproveToolCall}
            onReject={onRejectToolCall}
          />
        ))}
      </div>
    </div>
  )
}

export default AssistantPanel
