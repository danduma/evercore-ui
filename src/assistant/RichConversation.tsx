import React, { useMemo, useState } from 'react'
import { Bot, Brain, ChevronDown, ChevronRight, CircleDashed, Hammer, User } from 'lucide-react'
import { MarkdownMessage } from './MarkdownMessage'
import type { TaskLogItem } from '../core'
import { cn } from '../internal/utils/cn'

type ConversationRole = 'assistant' | 'user' | 'system'
type ToolStatus = 'pending' | 'success' | 'error'

interface ToolCallView {
  key: string
  tool: string
  status: ToolStatus
  input?: unknown
  output?: unknown
  error?: string | null
}

interface ReasoningEntry {
  iteration: number | null
  content: string
}

interface ConversationItem {
  id: string
  role: ConversationRole
  content: string
  createdAt: string | null
  tools: ToolCallView[]
  reasoning: ReasoningEntry[]
}

export interface RichConversationProps {
  logs: TaskLogItem[]
  loading?: boolean
  emptyLabel?: string
  className?: string
}

const toRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  return value as Record<string, unknown>
}

const parseJsonIfPossible = (value: string): unknown => {
  const trimmed = value.trim()
  if (!trimmed) {
    return value
  }
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      return JSON.parse(trimmed)
    } catch {
      return value
    }
  }
  return value
}

const toText = (value: unknown): string => {
  if (typeof value === 'string') {
    return value
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

const getField = (record: Record<string, unknown> | null, keys: string[]): unknown => {
  if (!record) {
    return undefined
  }
  for (const key of keys) {
    if (record[key] !== undefined) {
      return record[key]
    }
  }
  return undefined
}

const normalizeToolStatus = (log: TaskLogItem, meta: Record<string, unknown> | null): ToolStatus => {
  if (log.success === true) {
    return 'success'
  }
  if (log.success === false) {
    return 'error'
  }

  const status = typeof meta?.status === 'string' ? meta.status.toLowerCase() : ''
  if (status === 'success') {
    return 'success'
  }
  if (status === 'error' || meta?.is_error === true) {
    return 'error'
  }

  return 'pending'
}

const extractOutputMessage = (log: TaskLogItem, meta: Record<string, unknown> | null): string | null => {
  const toolName = String(log.tool_name || meta?.tool_name || meta?.tool || '').toLowerCase().trim()
  if (toolName !== 'output_message') {
    return null
  }

  const full = getField(meta, ['full_message', 'content_full', 'output_preview', 'output', 'result'])
  if (typeof full === 'string' && full.trim().length > 0) {
    return full
  }

  if (typeof log.message === 'string' && log.message.trim().length > 0) {
    return log.message
  }

  return null
}

const buildConversationItems = (logs: TaskLogItem[]): ConversationItem[] => {
  const ordered = [...logs].sort((a, b) => {
    if ((a.id || 0) !== (b.id || 0)) {
      return (a.id || 0) - (b.id || 0)
    }
    return new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
  })

  const items: ConversationItem[] = []
  let assistantIndex = 0
  let userIndex = 0
  let pendingReasoning: ReasoningEntry[] = []
  let pendingTools: ToolCallView[] = []

  const upsertTool = (tool: ToolCallView) => {
    const idx = pendingTools.findIndex((existing) => existing.key === tool.key)
    if (idx === -1) {
      pendingTools.push(tool)
      return
    }
    pendingTools[idx] = {
      ...pendingTools[idx],
      ...tool,
      status: tool.status,
      input: tool.input ?? pendingTools[idx].input,
      output: tool.output ?? pendingTools[idx].output,
      error: tool.error ?? pendingTools[idx].error,
    }
  }

  for (const log of ordered) {
    const logType = String(log.log_type || '').toLowerCase()
    const meta = toRecord(log.extradata)

    const outputMessage = extractOutputMessage(log, meta)
    if (outputMessage) {
      assistantIndex += 1
      items.push({
        id: `assistant-output-${assistantIndex}-${log.id}`,
        role: 'assistant',
        content: outputMessage,
        createdAt: log.created_at,
        tools: [...pendingTools],
        reasoning: [...pendingReasoning],
      })
      pendingTools = []
      pendingReasoning = []
      continue
    }

    const assistantReasoning =
      logType === 'assistant_reasoning' ||
      (logType.includes('reasoning') && logType.includes('assistant')) ||
      String(meta?.trace_type || '').toLowerCase() === 'responses_api_reasoning'

    if (assistantReasoning) {
      const source = typeof log.message === 'string' ? log.message : toText(getField(meta, ['content', 'output', 'result']))
      const content = source.trim()
      if (content) {
        pendingReasoning.push({
          iteration: typeof meta?.iteration === 'number' ? meta.iteration : null,
          content,
        })
      }
      continue
    }

    const isAssistantMessage =
      logType === 'assistant_message' ||
      (logType.includes('assistant') && !logType.includes('reasoning'))

    if (isAssistantMessage && typeof log.message === 'string' && log.message.trim().length > 0) {
      assistantIndex += 1
      items.push({
        id: `assistant-${assistantIndex}-${log.id}`,
        role: 'assistant',
        content: log.message,
        createdAt: log.created_at,
        tools: [...pendingTools],
        reasoning: [...pendingReasoning],
      })
      pendingTools = []
      pendingReasoning = []
      continue
    }

    const isUserMessage =
      logType === 'human_message' ||
      logType === 'user_message' ||
      String(meta?.role || '').toLowerCase() === 'user'

    if (isUserMessage && typeof log.message === 'string' && log.message.trim().length > 0) {
      userIndex += 1
      items.push({
        id: `user-${userIndex}-${log.id}`,
        role: 'user',
        content: log.message,
        createdAt: log.created_at,
        tools: [],
        reasoning: [],
      })
      continue
    }

    const isToolLog = Boolean(log.tool_name) || logType.startsWith('tool_')
    if (isToolLog) {
      const toolName = String(log.tool_name || meta?.tool_name || meta?.tool || 'tool').trim() || 'tool'
      const callIdRaw = getField(meta, ['tool_call_id', 'call_id', 'id'])
      const callId = typeof callIdRaw === 'string' || typeof callIdRaw === 'number' ? String(callIdRaw) : null
      const key = callId ? `${toolName}:${callId}` : `${toolName}:${log.id}`
      const inputRaw = getField(meta, ['input', 'arguments', 'args', 'payload', 'data'])
      const outputRaw = getField(meta, ['output', 'result', 'response', 'output_preview'])
      const parsedInput =
        typeof inputRaw === 'string' ? parseJsonIfPossible(inputRaw) : inputRaw
      const parsedOutput =
        typeof outputRaw === 'string' ? parseJsonIfPossible(outputRaw) : outputRaw

      const errorField = getField(meta, ['error_message', 'error'])
      const error = typeof errorField === 'string' ? errorField : null

      upsertTool({
        key,
        tool: toolName,
        status: normalizeToolStatus(log, meta),
        input: parsedInput,
        output: parsedOutput,
        error,
      })
      continue
    }
  }

  if (pendingReasoning.length > 0 || pendingTools.length > 0) {
    assistantIndex += 1
    items.push({
      id: `assistant-pending-${assistantIndex}`,
      role: 'assistant',
      content: 'Working...',
      createdAt: null,
      tools: [...pendingTools],
      reasoning: [...pendingReasoning],
    })
  }

  return items
}

const formatJson = (value: unknown): string => {
  if (typeof value === 'string') {
    return value
  }
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

const statusTone = (status: ToolStatus): string => {
  if (status === 'success') {
    return 'bg-emerald-500/10 text-emerald-700 border-emerald-500/20'
  }
  if (status === 'error') {
    return 'bg-rose-500/10 text-rose-700 border-rose-500/20'
  }
  return 'bg-muted text-muted-foreground border-border'
}

const roleIcon = (role: ConversationRole) => {
  if (role === 'assistant') {
    return <Bot className="h-3.5 w-3.5" />
  }
  if (role === 'user') {
    return <User className="h-3.5 w-3.5" />
  }
  return <CircleDashed className="h-3.5 w-3.5" />
}

const ReasoningPanel: React.FC<{ reasoning: ReasoningEntry[] }> = ({ reasoning }) => {
  const [open, setOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)

  const grouped = useMemo(() => {
    const groupedMap = new Map<string, { label: string; entries: string[]; order: number }>()
    reasoning.forEach((entry, index) => {
      const key = entry.iteration == null ? `auto-${index}` : `iter-${entry.iteration}`
      const label = entry.iteration == null ? 'Live' : `Iteration ${entry.iteration}`
      const existing = groupedMap.get(key)
      if (existing) {
        existing.entries.push(entry.content)
        return
      }
      groupedMap.set(key, {
        label,
        entries: [entry.content],
        order: entry.iteration == null ? 10_000 + index : entry.iteration,
      })
    })

    return [...groupedMap.values()].sort((a, b) => a.order - b.order)
  }, [reasoning])

  const latest = grouped[grouped.length - 1]
  const history = grouped.slice(0, -1)

  if (!latest) {
    return null
  }

  return (
    <div className="rounded-lg border border-border/60 bg-background/60">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-center justify-between px-3 py-2 text-left"
      >
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Brain className="h-3.5 w-3.5" />
          <span className="font-medium">Thoughts</span>
          <span className="inline-flex rounded-full border border-border px-2 py-0.5 text-[10px]">{latest.label}</span>
        </div>
        {open ? <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" /> : <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />}
      </button>

      {open ? (
        <div className="space-y-2 border-t border-border/60 px-3 py-2">
          <div className="space-y-2">
            {latest.entries.map((entry, idx) => (
              <p key={`${latest.label}-${idx}`} className="text-xs leading-relaxed text-muted-foreground">
                {entry}
              </p>
            ))}
          </div>

          {history.length > 0 ? (
            <div className="rounded-md border border-border/50">
              <button
                type="button"
                onClick={() => setHistoryOpen((prev) => !prev)}
                className="flex w-full items-center justify-between px-2 py-1.5 text-[11px] text-muted-foreground"
              >
                <span>History ({history.length})</span>
                {historyOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
              </button>
              {historyOpen ? (
                <div className="space-y-2 border-t border-border/50 px-2 py-2">
                  {history.map((item) => (
                    <div key={item.label} className="space-y-1 rounded-md bg-muted/40 p-2">
                      <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{item.label}</div>
                      {item.entries.map((entry, idx) => (
                        <p key={`${item.label}-${idx}`} className="text-xs leading-relaxed text-muted-foreground">
                          {entry}
                        </p>
                      ))}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

const ToolPanel: React.FC<{ tools: ToolCallView[] }> = ({ tools }) => {
  if (tools.length === 0) {
    return null
  }

  return (
    <div className="rounded-lg border border-border/60 bg-background/60">
      <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2 text-xs text-muted-foreground">
        <Hammer className="h-3.5 w-3.5" />
        <span className="font-medium">Tools</span>
        <span className="inline-flex rounded-full border border-border px-2 py-0.5 text-[10px]">{tools.length}</span>
      </div>

      <div className="px-2">
        {tools.map((tool) => (
          <details key={tool.key} className="border-b border-border/40 py-2 last:border-b-0">
            <summary className="cursor-pointer list-none">
              <div className="flex w-full items-center justify-between pr-2">
                <span className="text-xs font-medium text-foreground">{tool.tool}</span>
                <span className={cn('inline-flex rounded-full border px-2 py-0.5 text-[10px]', statusTone(tool.status))}>
                  {tool.status}
                </span>
              </div>
            </summary>

            <div className="space-y-2 rounded-md bg-muted/40 p-2">
              {tool.input !== undefined ? (
                <div>
                  <div className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Input</div>
                  <pre className="max-h-40 overflow-auto rounded bg-background p-2 text-[11px] text-foreground">
                    {formatJson(tool.input)}
                  </pre>
                </div>
              ) : null}

              {tool.output !== undefined ? (
                <div>
                  <div className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Output</div>
                  <pre className="max-h-40 overflow-auto rounded bg-background p-2 text-[11px] text-foreground">
                    {formatJson(tool.output)}
                  </pre>
                </div>
              ) : null}

              {tool.error ? (
                <div className="rounded border border-rose-500/30 bg-rose-500/5 p-2 text-[11px] text-rose-700">
                  {tool.error}
                </div>
              ) : null}
            </div>
          </details>
        ))}
      </div>
    </div>
  )
}

const ConversationBubble: React.FC<{ item: ConversationItem }> = ({ item }) => {
  const isUser = item.role === 'user'

  return (
    <div className={cn('flex w-full', isUser ? 'justify-end' : 'justify-start')}>
      <div className="max-w-[85%] space-y-2 md:max-w-[78%]">
        <div className={cn('inline-flex items-center gap-2 rounded-full px-2 py-0.5 text-[10px] text-muted-foreground', isUser ? 'ml-auto' : '')}>
          {roleIcon(item.role)}
          <span className="capitalize">{item.role}</span>
        </div>

        <div
          className={cn(
            'rounded-2xl border px-3 py-2.5 shadow-sm',
            isUser
              ? 'border-primary/20 bg-primary/5'
              : 'border-border/70 bg-card',
          )}
        >
          <MarkdownMessage content={item.content} className="text-sm" />
        </div>

        {item.reasoning.length > 0 ? <ReasoningPanel reasoning={item.reasoning} /> : null}
        {item.tools.length > 0 ? <ToolPanel tools={item.tools} /> : null}
      </div>
    </div>
  )
}

export const RichConversation: React.FC<RichConversationProps> = ({
  logs,
  loading = false,
  emptyLabel = 'No logs yet.',
  className,
}) => {
  const items = useMemo(() => buildConversationItems(logs), [logs])

  return (
    <div className={cn('relative min-h-0 flex-1 overflow-y-auto', className)}>
      <div className="space-y-3 p-3 md:p-4">
        {loading && items.length === 0 ? (
          <div className="text-xs text-muted-foreground">Loading...</div>
        ) : null}

        {!loading && items.length === 0 ? (
          <div className="text-sm text-muted-foreground">{emptyLabel}</div>
        ) : null}

        {items.map((item) => (
          <ConversationBubble key={item.id} item={item} />
        ))}
      </div>
    </div>
  )
}

