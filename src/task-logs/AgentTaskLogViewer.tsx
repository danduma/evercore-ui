import React, { useState, useRef, useEffect, useCallback } from 'react'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Loader2, Copy, Check, ChevronDown, ChevronRight, MoreVertical, Trash2, RefreshCcw, ChevronDown as ChevronDownIcon } from 'lucide-react'
import { formatDateTime } from '@/lib/utils'
import { logsApi } from '@/lib/api'
import { useUser } from '@/contexts/UserContext'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'

interface LogsTabProps {
  logs: any[]
  logFilter: { level: string; worker: string; projectOnly: boolean }
  setLogFilter: (filter: { level: string; worker: string; projectOnly: boolean }) => void
  loadLogs: () => void
  logsLoading: boolean
  isAdmin?: boolean
  onNavigate?: (tab: 'conversations' | 'review', id?: number | string) => void
  // Dashboard-level auto-refresh status and control
  dashboardAutoRefreshEnabled?: boolean
  onDashboardAutoRefreshChange?: (enabled: boolean) => void
}

const getLogLevel = (log: any) => {
  return log?.log_level ?? log?.level ?? ''
}

const getLogLevelColor = (level: string | undefined | null) => {
  if (!level) {
    return 'bg-muted text-muted-foreground border-border'
  }
  switch (level.toLowerCase()) {
    case 'error':
      return 'bg-destructive/10 text-destructive border-destructive/20'
    case 'warning':
    case 'warn':
      return 'bg-yellow-500/10 text-yellow-600 dark:text-yellow-400 border-yellow-500/20'
    case 'info':
      return 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20'
    case 'debug':
      return 'bg-muted text-muted-foreground border-border'
    default:
      return 'bg-muted text-muted-foreground border-border'
  }
}

const LogsTab: React.FC<LogsTabProps> = ({
  logs,
  logFilter,
  setLogFilter,
  loadLogs,
  logsLoading,
  isAdmin = false,
  onNavigate,
  dashboardAutoRefreshEnabled = false,
  onDashboardAutoRefreshChange,
}) => {
  const { hasPermission } = useUser()
  const [copiedId, setCopiedId] = useState<number | null>(null)
  const [actionBusy, setActionBusy] = useState<boolean>(false)
  const [confirmOpen, setConfirmOpen] = useState<boolean>(false)
  const [confirmCtx, setConfirmCtx] = useState<
    | null
    | { type: 'single' | 'upto'; log: any }
    | { type: 'clear_project' | 'clear_all' }
  >(null)
  const deleteBtnRef = useRef<HTMLButtonElement | null>(null)
  const [expanded, setExpanded] = useState<Set<number>>(new Set())
  const [renderedLogs, setRenderedLogs] = useState<any[]>([])
  const lastLogsRef = useRef<any[]>([])

  // Initialize rendered logs on first mount
  useEffect(() => {
    if (renderedLogs.length === 0 && logs.length > 0) {
      setRenderedLogs(logs)
      lastLogsRef.current = [...logs]
    }
  }, [logs, renderedLogs.length])

  // Only update rendered logs when they actually change
  useEffect(() => {
    const logsChanged = () => {
      if (logs.length !== lastLogsRef.current.length) return true
      for (let i = 0; i < logs.length; i++) {
        const current = logs[i]
        const previous = lastLogsRef.current[i]
        if (!previous || current.id !== previous.id ||
            current.message !== previous.message ||
            current.created_at !== previous.created_at ||
            current.worker_id !== previous.worker_id ||
            current.task_id !== previous.task_id ||
            current.log_level !== previous.log_level ||
            current.level !== previous.level ||
            JSON.stringify(current.extradata) !== JSON.stringify(previous.extradata)) {
          return true
        }
      }
      return false
    }

    if (logsChanged()) {
      lastLogsRef.current = [...logs]
      setRenderedLogs(logs)
    }
  }, [logs])

  const handleCopy = async (log: any) => {
    try {
      const taskInfo = log.task_id ? ` Task: ${log.task_id}` : ''
      const loggerInfo = log.logger_name ? ` [${log.logger_name}]` : ''
      const level = getLogLevel(log)
      const header = `[${formatDateTime(log.created_at)}] [${level}] Worker: ${log.worker_id}${taskInfo}${loggerInfo}`
      const lines = [header, `Message: ${log.message}`]
      if (log.traceback) {
        lines.push('Traceback:\n' + log.traceback)
      }
      const copyText = lines.join('\n')

      await navigator.clipboard.writeText(copyText)
      setCopiedId(log.id)
      setTimeout(() => setCopiedId(null), 2000)
    } catch (error) {
      console.error('Failed to copy log:', error)
      // Fallback for older browsers
      const textArea = document.createElement('textarea')
      const taskInfo = log.task_id ? ` Task: ${log.task_id}` : ''
      const loggerInfo = log.logger_name ? ` [${log.logger_name}]` : ''
      const level = getLogLevel(log)
      textArea.value = `[${formatDateTime(log.created_at)}] [${level}] Worker: ${log.worker_id}${taskInfo}${loggerInfo}
Message: ${log.message}`
      document.body.appendChild(textArea)
      textArea.select()
      document.execCommand('copy')
      document.body.removeChild(textArea)
      setCopiedId(log.id)
      setTimeout(() => setCopiedId(null), 2000)
    }
  }

  const runConfirmedAction = async () => {
    if (!confirmCtx) {
      console.warn('[LogsTab] runConfirmedAction called with no context')
      return
    }
    const anyCtx: any = confirmCtx
    const type: 'single' | 'upto' | 'clear_project' | 'clear_all' = anyCtx.type
    try {
      setActionBusy(true)
      console.log('[LogsTab] Deleting logs action', anyCtx)
      if (type === 'single') {
        const { log } = anyCtx as { type: 'single'; log: any }
        const res = await logsApi.deleteLog(log.id)
        console.log('[LogsTab] delete single response', res?.data)
      } else if (type === 'upto') {
        const { log } = anyCtx as { type: 'upto'; log: any }
        const opts: any = {}
        if (logFilter.level) opts.level = logFilter.level
        if (log.worker_id) opts.worker_id = log.worker_id
        const res = await logsApi.deleteLogsUpTo(log.created_at, opts)
        console.log('[LogsTab] delete upto response', res?.data)
      } else if (type === 'clear_all') {
        const res = await logsApi.deleteLogsUpTo(new Date().toISOString(), {})
        console.log('[LogsTab] clear all response', res?.data)
      }
      await loadLogs()
    } catch (e) {
      console.error('Delete action failed:', e)
    } finally {
      setActionBusy(false)
      setConfirmOpen(false)
      setConfirmCtx(null)
    }
  }

  useEffect(() => {
    if (confirmOpen) {
      const t = setTimeout(() => deleteBtnRef.current?.focus(), 0)
      return () => clearTimeout(t)
    }
  }, [confirmOpen])


  return (
    <div className="flex h-full w-full flex-col space-y-4 min-h-0">
      {/* Mobile-first header layout */}
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between shrink-0">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:gap-4">
          <h2 className="text-xl font-semibold">Task Logs</h2>
          <div className="flex items-center space-x-2">
            <Switch
              id="auto-refresh"
              checked={dashboardAutoRefreshEnabled}
              onCheckedChange={(checked) => onDashboardAutoRefreshChange?.(!!checked)}
            />
            <Label htmlFor="auto-refresh" className="text-sm">Auto-refresh</Label>
            {dashboardAutoRefreshEnabled && (
              <span className="text-xs text-green-600 dark:text-green-400 bg-green-500/10 px-1.5 py-0.5 rounded">
                Active
              </span>
            )}
          </div>
        </div>
        <div className="flex flex-col gap-2 md:flex-row md:items-center md:gap-2 w-full md:w-auto">
          <div className="flex items-center space-x-2">
            <Checkbox
              id="project-only"
              checked={logFilter.projectOnly === true}
              onCheckedChange={(checked) => setLogFilter({ ...logFilter, projectOnly: !!checked })}
            />
            <Label htmlFor="project-only" className="text-sm">Task only</Label>
          </div>
          <div className="flex flex-col gap-2 md:flex-row md:gap-2">
            <Input
              placeholder="Filter by worker ID..."
              value={logFilter.worker}
              onChange={(e) => setLogFilter({...logFilter, worker: e.target.value})}
              className="w-full md:w-48"
            />
            <Select value={logFilter.level || 'ALL'} onValueChange={(v) => setLogFilter({ ...logFilter, level: v === 'ALL' ? '' : v })}>
              <SelectTrigger className="w-full md:w-40">
                <SelectValue placeholder="All levels" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All levels</SelectItem>
                <SelectItem value="ERROR">Error</SelectItem>
                <SelectItem value="WARNING">Warning</SelectItem>
                <SelectItem value="INFO">Info</SelectItem>
                <SelectItem value="DEBUG">Debug</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex gap-2 w-full md:w-auto">
            {hasPermission('can_delete_logs') && (
              <Button
                variant="outline"
                disabled={logsLoading || renderedLogs.length === 0}
                onClick={() => { setConfirmCtx({ type: 'clear_all' }); setConfirmOpen(true) }}
                className="flex-1 md:flex-none"
              >
                <Trash2 className="h-4 w-4 mr-2" />
                <span className="hidden sm:inline">Clear ALL logs</span>
                <span className="sm:hidden">Clear All</span>
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              disabled={logsLoading}
              onClick={loadLogs}
              className="flex-1 md:flex-none flex items-center gap-2"
            >
              {logsLoading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <RefreshCcw className="h-4 w-4" />
              )}
              <span className="hidden sm:inline">Refresh</span>
            </Button>
          </div>
        </div>
      </div>

      <Card className="w-full flex-1 min-h-0">
        <CardContent className="p-0 h-full">
          <div className="h-full min-h-0 overflow-y-auto overflow-x-hidden">
            {logsLoading ? (
              <div className="flex items-center justify-center h-32">
                <Loader2 className="h-6 w-6 animate-spin mr-2" />
                Loading logs...
              </div>
            ) : renderedLogs.length === 0 ? (
              <div className="p-8 text-center text-muted-foreground">
                No logs available for the selected task. Select a task to view its logs.
              </div>
            ) : (
              <div className="divide-y">
                {renderedLogs.map((log) => (
                  <div key={log.id} className="group p-3 hover:bg-muted/50 relative w-full">
                    {/* Mobile-first log entry layout */}
                    <div className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between md:gap-3 w-full">
                      <div className="flex flex-col gap-2 min-w-0 flex-1 w-full">
                        {/* Badges row - responsive flex wrap */}
                        <div className="flex flex-wrap items-center gap-1.5 w-full">
                          <Badge className={`${getLogLevelColor(getLogLevel(log))} text-xs px-1.5 py-0.5`}>
                            {getLogLevel(log)}
                          </Badge>
                          <span className="text-xs text-blue-600 dark:text-blue-400 bg-blue-500/10 px-1.5 py-0.5 rounded">
                            {log.worker_id?.slice(0, 8)}
                          </span>
                          {log.task_id && (
                            <span className="text-xs text-green-600 dark:text-green-400 bg-green-500/10 px-1.5 py-0.5 rounded">
                              Task #{log.task_id}
                            </span>
                          )}
                          {log.logger_name && (
                            <span className="text-xs text-muted-foreground">
                              {log.logger_name}
                            </span>
                          )}
                          {log.extradata?.conversation_id && onNavigate && (
                            <button
                              onClick={() => onNavigate('conversations', log.extradata.conversation_id)}
                              className="text-xs text-purple-600 dark:text-purple-400 bg-purple-500/10 px-1.5 py-0.5 rounded hover:bg-purple-500/20 transition-colors"
                            >
                              Conv #{log.extradata.conversation_id}
                            </button>
                          )}
                          {log.extradata?.ticket_id && onNavigate && (
                            <button
                              onClick={() => onNavigate('review')}
                              className="text-xs text-indigo-600 dark:text-indigo-400 bg-indigo-500/10 px-1.5 py-0.5 rounded hover:bg-indigo-500/20 transition-colors"
                            >
                              {log.extradata.ticket_id}
                            </button>
                          )}
                        </div>
                        {/* Actions row for mobile */}
                        <div className="flex items-center justify-between md:hidden w-full">
                          <span className="text-xs text-muted-foreground">
                            {formatDateTime(log.created_at)}
                          </span>
                          <div className="flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-8 w-8 p-0"
                              onClick={() => handleCopy(log)}
                            >
                              {copiedId === log.id ? (
                                <Check className="h-4 w-4 text-green-600 dark:text-green-400" />
                              ) : (
                                <Copy className="h-4 w-4" />
                              )}
                            </Button>
                            {isAdmin && (
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    className="h-8 w-8 p-0"
                                    aria-label="Log actions"
                                  >
                                    <MoreVertical className="h-4 w-4" />
                                  </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="w-44" onCloseAutoFocus={(e) => e.preventDefault()}>
                                  {hasPermission('can_delete_logs') && (
                                    <>
                                      <DropdownMenuItem
                                        onSelect={() => { setTimeout(() => { setConfirmCtx({ type: 'single', log }); setConfirmOpen(true) }, 10) }}
                                        className="flex items-center gap-2"
                                        disabled={actionBusy}
                                      >
                                        <Trash2 className="h-3.5 w-3.5" /> Delete
                                      </DropdownMenuItem>
                                      <DropdownMenuItem
                                        onSelect={() => { setTimeout(() => { setConfirmCtx({ type: 'upto', log }); setConfirmOpen(true) }, 10) }}
                                        className="flex items-center gap-2"
                                        disabled={actionBusy}
                                      >
                                        <Trash2 className="h-3.5 w-3.5" /> Delete up to here
                                      </DropdownMenuItem>
                                    </>
                                  )}
                                </DropdownMenuContent>
                              </DropdownMenu>
                            )}
                          </div>
                        </div>
                      </div>
                      {/* Desktop actions */}
                      <div className="hidden md:flex items-center gap-2 flex-shrink-0">
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 w-6 p-0 opacity-0 group-hover:opacity-100 transition-opacity duration-200"
                          onClick={() => handleCopy(log)}
                        >
                          {copiedId === log.id ? (
                            <Check className="h-3 w-3 text-green-600 dark:text-green-400" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                        </Button>
                        {isAdmin && (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-6 w-6 p-0 opacity-0 group-hover:opacity-100 transition-opacity duration-200"
                                aria-label="Log actions"
                              >
                                <MoreVertical className="h-3.5 w-3.5" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-44" onCloseAutoFocus={(e) => e.preventDefault()}>
                              {hasPermission('can_delete_logs') && (
                                <>
                                  <DropdownMenuItem
                                    onSelect={() => { setTimeout(() => { setConfirmCtx({ type: 'single', log }); setConfirmOpen(true) }, 10) }}
                                    className="flex items-center gap-2"
                                    disabled={actionBusy}
                                  >
                                    <Trash2 className="h-3.5 w-3.5" /> Delete
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    onSelect={() => { setTimeout(() => { setConfirmCtx({ type: 'upto', log }); setConfirmOpen(true) }, 10) }}
                                    className="flex items-center gap-2"
                                    disabled={actionBusy}
                                  >
                                    <Trash2 className="h-3.5 w-3.5" /> Delete up to here
                                  </DropdownMenuItem>
                                </>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        )}
                        <span className="text-xs text-muted-foreground whitespace-nowrap">
                          {formatDateTime(log.created_at)}
                        </span>
                      </div>
                    </div>
                    <div className="mt-2 text-sm text-foreground font-mono bg-muted p-3 rounded text-wrap break-words leading-relaxed w-full overflow-hidden">
                      {log.message}
                    </div>
                    {(() => {
                      const level = (getLogLevel(log) || '').toUpperCase()
                      const isError = level === 'ERROR'
                      const isPrompt = (!!log.traceback) && (
                        (level === 'INFO' && log.logger_name === 'llm_call') ||
                        (level === 'ERROR' && (log.logger_name === 'llm_no_pages' || log.logger_name === 'llm_invalid_json'))
                      )
                      if ((isError || isPrompt) && !!log.traceback) {
                        const label = isPrompt ? 'prompt' : 'traceback'
                        return (
                          <div className="mt-1">
                            <button
                              className="text-xs text-blue-600 dark:text-blue-400 hover:underline inline-flex items-center gap-1"
                              onClick={() => {
                                const next = new Set(expanded)
                                if (next.has(log.id)) next.delete(log.id); else next.add(log.id)
                                setExpanded(next)
                              }}
                            >
                              {expanded.has(log.id) ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                              {expanded.has(log.id) ? `Hide ${label}` : `Show ${label}`}
                            </button>
                            {expanded.has(log.id) && (
                              <pre className="mt-2 max-h-64 overflow-auto overflow-x-auto bg-black dark:bg-gray-900 text-green-200 dark:text-green-100 text-xs rounded p-3 whitespace-pre-wrap leading-relaxed w-full">
                                {log.traceback}
                              </pre>
                            )}
                          </div>
                        )
                      }
                      return null
                    })()}
                  </div>
                ))}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Confirmation dialog - only show for users with delete logs permission */}
      {hasPermission('can_delete_logs') && (
        <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <DialogContent
            tabIndex={-1}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return
              const ae = document.activeElement as HTMLElement | null
              const isButton = !!ae && (ae.tagName === 'BUTTON' || ae.getAttribute('role') === 'button')
              if (isButton) {
                // Let the focused button handle Enter natively
                return
              }
              e.preventDefault()
              e.stopPropagation()
              if (!actionBusy) runConfirmedAction()
            }}
          >
            <DialogHeader>
              <DialogTitle>
                {confirmCtx?.type === 'single' && 'Delete this log entry?'}
                {confirmCtx?.type === 'upto' && 'Delete logs up to here?'}
                {confirmCtx?.type === 'clear_project' && 'Clear all task logs?'}
                {confirmCtx?.type === 'clear_all' && 'Clear ALL logs?'}
              </DialogTitle>
              <DialogDescription>
                {confirmCtx?.type === 'single' && 'This action will permanently remove this log entry.'}
                {confirmCtx?.type === 'upto' && (
                  'This will permanently remove all logs up to (and including) this timestamp for the same worker' +
                  (logFilter.level ? ` and level ${logFilter.level}` : '') +
                  '.'
                )}
                {confirmCtx?.type === 'clear_all' && 'This will permanently remove ALL logs from all workers. This cannot be undone!'}
              </DialogDescription>
            </DialogHeader>
            <div className="mt-4 flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => { setConfirmOpen(false); setConfirmCtx(null) }} disabled={actionBusy}>Cancel</Button>
              <Button
                type="button"
                variant="destructive"
                onClick={runConfirmedAction}
                disabled={actionBusy}
                autoFocus
                ref={deleteBtnRef}
              >
                {actionBusy ? 'Deleting…' : 'Delete'}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}

export const AgentTaskLogViewer = React.memo(LogsTab)
export type AgentTaskLogViewerProps = LogsTabProps
export default React.memo(LogsTab)
