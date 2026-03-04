import React, { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { RefreshCw, Plus, ChevronDown, Ticket } from 'lucide-react'
import { t } from '@/lib/i18n'
import { TicketFlowManager, fallbackSettings } from '@/components/dashboard/dashboard/managers/TicketFlowManager'
import TicketFlowColumn from '@/components/dashboard/dashboard/ticketflow/TicketFlowColumn'
import TicketFlowFilters from '@/components/dashboard/dashboard/ticketflow/TicketFlowFilters'
import CompletedTasksDropdown from '@/components/dashboard/dashboard/ticketflow/CompletedTasksDropdown'
import NewTicketModal from '@/components/dashboard/dashboard/ticketflow/NewTicketModal'
import type { TicketFlowTabProps } from '@/components/dashboard/dashboard/ticketflow/types'
import type { TicketFlowStage, TicketOrigin, TicketFlowFilter, AgentTask, AgentTaskState, TicketSummary, TaskWithTicketData, TicketWithAggregatedData, ConversationSummary, TicketStageName, TicketFlowPillState, ReviewerOption } from '@/types/dashboard'
import AgentTaskDetailPanel from '@/components/dashboard/dashboard/AgentTaskDetailPanel'
import { dashboardApi } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useNavigate } from 'react-router-dom'
import TicketTimelineManager from '@/components/dashboard/dashboard/managers/TicketTimelineManager'
import TicketDetailDialog from '@/components/dashboard/dashboard/TicketDetailDialog'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useUser } from '@/contexts/UserContext'

const STAGE_ORDER: TicketFlowStage[] = ['ingestion', 'triage', 'planning', 'workflow_approval', 'running', 'review', 'merge']

const AVAILABLE_ORIGINS: TicketOrigin[] = ['public_comment', 'assistant', 'mission', 'other', 'test', 'manual']

const RECENT_TASK_WINDOW_MS = 30_000

const resolveTicketId = (value: { ticket_id?: string | null }) => value.ticket_id ?? null

const TicketFlowTab: React.FC<TicketFlowTabProps> = ({
  tasks,
  tickets,
  conversationById,
  onRefresh,
  onRefreshTickets,
  isAdmin,
  openConversation,
  getMeta,
  tasksLoading,
  selectedTaskId,
  onSelectTask,
  selectedTask,
  taskDetailLoading,
  taskActionBusy,
  taskActionError,
  onClearTaskError,
  onRerunSelectedTask,
  selectedTaskLogs,
  expandedLogs,
  onNavigateToTask,
  onToggleLog,
  manager: providedManager,
  onOpenSettings,
  onClaudeLogin,
  isClaudeLoginInProgress,
}) => {
  const navigate = useNavigate()
  const ownsManager = !providedManager
  const managerRef = useRef<TicketFlowManager | null>(providedManager ?? null)
  if (!managerRef.current) {
    managerRef.current = new TicketFlowManager({ initialSettings: fallbackSettings })
  }
  const manager = managerRef.current
  const { user, loading: userLoading } = useUser()

  const timelineManagerRef = useRef<TicketTimelineManager | null>(null)
  if (!timelineManagerRef.current) {
    timelineManagerRef.current = new TicketTimelineManager({
      fetcher: async (id) => dashboardApi.getTicketHistory(id),
    })
  }
  const timelineManager = timelineManagerRef.current

  const snapshot = useSyncExternalStore(
    (listener) => manager.subscribe(listener),
    () => manager.getSnapshot(),
    () => manager.getSnapshot(),
  )

  const taskFingerprintRef = useRef<Map<number, string>>(new Map())
  const initializedRef = useRef(false)
  const [newlyAppearedTaskIds, setNewlyAppearedTaskIds] = React.useState<Set<number>>(new Set())
  const seenTicketIdsRef = useRef<Set<string>>(new Set())
  const defaultMyTicketsAppliedRef = React.useRef(false)

  useEffect(() => {
    // Track newly created tickets when they first appear in ticket summaries
    const currentTicketIds = new Set(tickets.map(t => t.ticket_id).filter(Boolean) as string[])
    const previousTicketIds = new Set(ticketStageRef.current.keys())
    
    // Find tickets that are new (not in previous tracking)
    currentTicketIds.forEach(ticketId => {
      if (!previousTicketIds.has(ticketId)) {
        newlyCreatedTicketIdsRef.current.add(ticketId)
        // Clear the "newly created" flag after a delay
        setTimeout(() => {
          newlyCreatedTicketIdsRef.current.delete(ticketId)
        }, 2000) // Clear after 2 seconds
      }
    })

    // Set ticket summaries - this is now the ONLY source of truth for display
    manager.setTicketSummaries(tickets)

    if (!initializedRef.current) {
      initializedRef.current = true
    }
  }, [manager, tickets, conversationById])

  useEffect(() => {
    manager.setTasks(tasks, conversationById)
  }, [manager, tasks, conversationById])

  useEffect(() => {
    if (defaultMyTicketsAppliedRef.current) {
      return
    }
    if (userLoading || !user) {
      return
    }

    const isUserAdmin = (user.role ?? '').toLowerCase() === 'admin'
    if (isUserAdmin) {
      defaultMyTicketsAppliedRef.current = true
      return
    }

    const displayName = user.full_name || user.username || ''
    if (!displayName) {
      return
    }

    const currentFilters = manager.getFilters()
    const hasOwnerFilter = (currentFilters.owner ?? '').trim().length > 0
    const hasMyTicketsFlag = currentFilters.myTickets != null

    if (hasOwnerFilter || hasMyTicketsFlag) {
      defaultMyTicketsAppliedRef.current = true
      return
    }

    manager.setFilters({
      ...currentFilters,
      owner: displayName,
      myTickets: true,
    })
    defaultMyTicketsAppliedRef.current = true
  }, [manager, user, userLoading])

  // Debounced ticket refresh to avoid excessive API calls when multiple ticket updates arrive
  // Track newly created tickets to exclude them from movement detection
  const newlyCreatedTicketIdsRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    if (!ownsManager) {
      return () => {}
    }
    return () => {
      manager.destroy()
    }
  }, [manager, ownsManager])

  // Clear newly appeared task IDs after animation completes (420ms animation + buffer)
  useEffect(() => {
    if (newlyAppearedTaskIds.size === 0) return
    const timer = setTimeout(() => {
      setNewlyAppearedTaskIds(new Set())
    }, 1000)
    return () => clearTimeout(timer)
  }, [newlyAppearedTaskIds.size])

  // Ticket display is now driven entirely by ticket summaries, not tasks
  const tasksByWorkflow = useMemo(() => {
    const grouped = new Map<string, AgentTask[]>()
    tasks.forEach((task) => {
      const ticketId = task.ticket_id
      if (!ticketId) {
        return
      }
      const collection = grouped.get(ticketId) ?? []
      collection.push(task)
      grouped.set(ticketId, collection)
    })
    return grouped
  }, [tasks])

  const recentTicketIds = useMemo(() => {
    const now = Date.now()
    const ids = new Set<string>()
    tickets.forEach((ticket) => {
      const createdAt = ticket.last_updated_at ? new Date(ticket.last_updated_at).getTime() : null
      if (createdAt && now - createdAt <= RECENT_TASK_WINDOW_MS) {
        ids.add(ticket.ticket_id)
      }
    })
    return ids
  }, [tickets])

  const recentlyUpdatedTicketIds = useMemo(() => {
    const now = Date.now()
    const ids = new Set<string>()
    tickets.forEach((ticket) => {
      const updatedAt = ticket.last_updated_at
      if (!updatedAt) return
      const updatedTime = new Date(updatedAt).getTime()
      if (Number.isFinite(updatedTime) && now - updatedTime <= RECENT_TASK_WINDOW_MS) {
        ids.add(ticket.ticket_id)
      }
    })
    return ids
  }, [tickets])

  const availableOwners = useMemo(() => {
    const owners = new Map<string, ReviewerOption>()
    tickets.forEach((ticket) => {
      if (ticket.owner_display_name && ticket.owner_type) {
        const key = `${ticket.owner_type}:${ticket.owner_display_name}`
        if (!owners.has(key)) {
          owners.set(key, {
            displayName: ticket.owner_display_name,
            email: ticket.owner_email,
            type: ticket.owner_type,
          })
        }
      }
    })
    return Array.from(owners.values()).sort((a, b) => a.displayName.localeCompare(b.displayName))
  }, [tickets])

  // Track ticket stages to detect stage changes (movement)
  const ticketStageRef = useRef<Map<string, TicketFlowStage>>(new Map())
  const [movingTicketIds, setMovingTicketIds] = React.useState<Set<string>>(new Set())
  const movingTicketTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  
  // Track "ghost" tickets that have finished but are kept visible for animation
  const ghostTicketsRef = useRef<Map<string, { ticket: TicketWithAggregatedData, stage: TicketFlowStage, expiresAt: number }>>(new Map())
  const [ghostUpdateHash, setGhostUpdateHash] = React.useState(0) // Used to force re-render for ghost cleanup
  
  const { flowColumns, flowFinishedTickets, flowFinishingTicketIds } = useMemo(() => {
    const rawFinishedTickets = manager.getCompletedTickets()
    const rawColumns = STAGE_ORDER.map((stage) => ({
      stage,
      tickets: manager.getTicketsByStage(stage),
    }))
    
    // Detect newly finished tickets by comparing with previous stages
    // We do this inside useMemo to capture the transition immediately before render
    const currentStages = new Map<string, TicketFlowStage>()
    rawColumns.forEach(({ tickets: stageTickets }) => {
      stageTickets.forEach((ticket) => {
        currentStages.set(ticket.ticketId, ticket.stage)
      })
    })
    rawFinishedTickets.forEach((ticket) => {
      currentStages.set(ticket.ticketId, ticket.stage)
    })
    
    // Check for tickets that were active but are now finished
    const prevStages = ticketStageRef.current
    const finishedIds = new Set(rawFinishedTickets.map(t => t.ticketId))
    const now = Date.now()
    
    if (initializedRef.current) {
        prevStages.forEach((prevStage, ticketId) => {
            // If it was active (not finished) and is now finished (or gone from active stages and in finished list)
            if (prevStage !== 'finished' && finishedIds.has(ticketId) && !currentStages.has(ticketId)) {
                // Ticket disappeared from active columns but exists in finished list
                // This is a candidate for a ghost ticket!
                // We need to find the ticket data. Since it's in finishedTickets now, we can use that,
                // BUT we want to display it in the *previous* stage column.
                
                const finishedTicket = rawFinishedTickets.find(t => t.ticketId === ticketId)
                if (finishedTicket) {
                    ghostTicketsRef.current.set(ticketId, {
                        ticket: finishedTicket, // Use the finished ticket data (so it shows success state)
                        stage: prevStage,
                        expiresAt: now + 1200 // 1.2s animation duration
                    })
                }
            } else if (prevStage !== 'finished' && finishedIds.has(ticketId) && currentStages.get(ticketId) === 'finished') {
                // Also handle case where stage explicitly says 'finished' but it was previously active
                 const finishedTicket = rawFinishedTickets.find(t => t.ticketId === ticketId)
                 if (finishedTicket) {
                     ghostTicketsRef.current.set(ticketId, {
                         ticket: finishedTicket,
                         stage: prevStage,
                         expiresAt: now + 1200
                     })
                 }
            }
        })
    }
    
    // Filter out expired ghosts
    const activeGhosts = new Map<string, { ticket: TicketWithAggregatedData, stage: TicketFlowStage }>()
    const remainingGhosts = new Map<string, { ticket: TicketWithAggregatedData, stage: TicketFlowStage, expiresAt: number }>()
    
    ghostTicketsRef.current.forEach((ghost, id) => {
        if (ghost.expiresAt > now) {
            activeGhosts.set(id, ghost)
            remainingGhosts.set(id, ghost)
        }
    })
    ghostTicketsRef.current = remainingGhosts
    
    // Merge ghosts into columns
    const columnsWithGhosts = rawColumns.map(col => {
        // Find ghosts for this stage
        const ghostsForStage: TicketWithAggregatedData[] = []
        activeGhosts.forEach((ghost, id) => {
            if (ghost.stage === col.stage) {
                ghostsForStage.push(ghost.ticket)
            }
        })
        
        if (ghostsForStage.length > 0) {
            return {
                ...col,
                tickets: [...col.tickets, ...ghostsForStage]
            }
        }
        return col
    })
    
    const finishingIds = new Set(activeGhosts.keys())

    return {
      flowColumns: columnsWithGhosts,
      flowFinishedTickets: rawFinishedTickets,
      flowFinishingTicketIds: finishingIds
    }
  }, [manager, snapshot, ghostUpdateHash]) // Re-run when manager updates OR when we force update for ghosts

  // Timer to clean up ghosts
  useEffect(() => {
    if (ghostTicketsRef.current.size === 0) return
    
    const now = Date.now()
    let minDelay = 10000
    
    ghostTicketsRef.current.forEach(ghost => {
        const delay = Math.max(0, ghost.expiresAt - now)
        if (delay < minDelay) minDelay = delay
    })
    
    const timer = setTimeout(() => {
        setGhostUpdateHash(h => h + 1)
    }, minDelay + 10) // Small buffer
    
    return () => clearTimeout(timer)
  }, [ghostUpdateHash, flowColumns /* columns dependency ensures we check after new ghosts added */])

  // Detect stage changes and mark tickets as moving (Stage to Stage only now)
  useEffect(() => {
    // Don't detect movement during initial load
    if (!initializedRef.current) {
      // Still update the stage reference for initial load
      const currentStages = new Map<string, TicketFlowStage>()
      flowColumns.forEach(({ tickets: stageTickets }) => {
        stageTickets.forEach((ticket) => {
          currentStages.set(ticket.ticketId, ticket.stage)
        })
      })
      flowFinishedTickets.forEach((ticket) => {
        currentStages.set(ticket.ticketId, ticket.stage)
      })
      ticketStageRef.current = currentStages
      return
    }

    const newMovingTickets = new Set<string>()
    const currentStages = new Map<string, TicketFlowStage>()

    // Collect all tickets and their current stages
    flowColumns.forEach(({ tickets: stageTickets }) => {
      stageTickets.forEach((ticket) => {
        currentStages.set(ticket.ticketId, ticket.stage)
      })
    })
    flowFinishedTickets.forEach((ticket) => {
      currentStages.set(ticket.ticketId, ticket.stage)
    })

    // Compare with previous stages to detect changes
    // EXCLUDE newly created tickets from movement detection
    currentStages.forEach((currentStage, ticketId) => {
      const previousStage = ticketStageRef.current.get(ticketId)
      // Only mark as moving if:
      // 1. Ticket was previously tracked (not newly created)
      // 2. Stage actually changed
      // 3. Ticket is not in the newly created set
      if (
        previousStage !== undefined &&
        previousStage !== currentStage &&
        !newlyCreatedTicketIdsRef.current.has(ticketId)
      ) {
         // Regular stage change between active stages
         // Note: We ignore 'finishing' here as it's handled by ghosts now
         if (!flowFinishingTicketIds.has(ticketId)) {
             newMovingTickets.add(ticketId)
         }
      }
    })

    // Update moving tickets
    if (newMovingTickets.size > 0) {
      setMovingTicketIds((prev) => {
        const next = new Set(prev)
        newMovingTickets.forEach((id) => next.add(id))
        return next
      })

      // Clear any existing timers for these tickets
      newMovingTickets.forEach((ticketId) => {
        const existingTimer = movingTicketTimersRef.current.get(ticketId)
        if (existingTimer) {
          clearTimeout(existingTimer)
        }
      })

      // Set new timers to clear moving state after animation duration
      newMovingTickets.forEach((ticketId) => {
        const timer = setTimeout(() => {
          setMovingTicketIds((prev) => {
            const next = new Set(prev)
            next.delete(ticketId)
            return next
          })
          movingTicketTimersRef.current.delete(ticketId)
        }, 600) // Slightly longer than animation to ensure icon stays visible
        movingTicketTimersRef.current.set(ticketId, timer)
      })
    }

    // Update the stage reference
    ticketStageRef.current = currentStages

    // Cleanup function
    return () => {
      movingTicketTimersRef.current.forEach((timer) => clearTimeout(timer))
      movingTicketTimersRef.current.clear()
    }
  }, [flowColumns, flowFinishedTickets, flowFinishingTicketIds])

  const [ticketWfIdOverride, setTicketWfIdOverride] = React.useState<string | null>(null)
  const [newTicketModalOpen, setNewTicketModalOpen] = React.useState(false)
  const [filtersOpen, setFiltersOpen] = React.useState(false) // Collapsed by default on mobile

  const handleSelectTicket = useCallback(
    (ticketId: string) => {
      onClearTaskError()
      setTicketWfIdOverride(ticketId)
      // Find first task for this ticket to maintain compatibility with existing selection logic
      const ticketTasks = tasksByWorkflow.get(ticketId) ?? []
      const firstTask = ticketTasks[0]
      if (firstTask) {
        const nextValue = selectedTaskId === firstTask.id ? null : firstTask.id
        onSelectTask(nextValue)
      } else {
        onSelectTask(null)
      }
    },
    [onClearTaskError, onSelectTask, selectedTaskId, tasksByWorkflow],
  )

  const handleRefresh = useCallback(() => {
    if (onRefreshTickets) {
      onRefreshTickets()
      return
    }
    // Fallback for older wiring paths.
    onRefresh()
  }, [onRefresh, onRefreshTickets])

  const handleClearFilters = useCallback(() => {
    manager.setFilters({})
  }, [manager])

  const handleFiltersChange = useCallback(
    (nextFilters: TicketFlowFilter) => {
      manager.setFilters(nextFilters)
    },
    [manager],
  )

  const handleLoadMoreCompleted = useCallback(() => {
    handleRefresh()
  }, [handleRefresh])

  const onRerun = useCallback(async () => {
    if (selectedTaskId == null) {
      return
    }
    await onRerunSelectedTask()
  }, [onRerunSelectedTask, selectedTaskId])

  // Ticket detail (workflow detail + graph) for selected ticket
  const selectedWorkflowId = React.useMemo(() => {
    if (ticketWfIdOverride) {
      return ticketWfIdOverride
    }
    if (selectedTaskId == null || selectedTaskId <= 0) {
      return null
    }
    const matchingTask = tasks.find((task) => task.id === selectedTaskId)
    if (matchingTask) {
      return resolveTicketId(matchingTask)
    }
    if (selectedTask) {
      return resolveTicketId(selectedTask)
    }
    return null
  }, [ticketWfIdOverride, selectedTaskId, tasks, selectedTask])

  const handleCloseTicketDialog = useCallback(() => {
    onClearTaskError()
    setTicketWfIdOverride(null)
    onSelectTask(null)
  }, [onClearTaskError, onSelectTask])

  const handleViewInReview = useCallback((id: string) => {
    setTicketWfIdOverride(null)
    onSelectTask(null)
    navigate('/review')
  }, [navigate, onSelectTask])

  const handleNewTicketCreated = useCallback(() => {
    // Immediately refresh tickets when a new ticket is created
    // This ensures the ticket appears with the correct stage right away
    if (onRefreshTickets) {
      onRefreshTickets()
    }
  }, [onRefreshTickets])

  return (
    <div className="flex flex-col min-h-0 w-full h-full">
      <Card className="flex-1 flex flex-col min-h-0 border border-muted-foreground/30">
        <CardHeader className="flex-shrink-0 border-b border-muted-foreground/20 p-2 pb-2 bg-muted rounded-t-lg">
          <Collapsible open={filtersOpen} onOpenChange={setFiltersOpen} className="w-full">
            <div className="flex flex-wrap items-center lg:flex-nowrap lg:items-start gap-3">
              <CollapsibleTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="flex items-center gap-2 lg:hidden order-1"
                >
                  <span className="text-sm font-medium">
                    {t('dashboard.ticketFlow.filters.title', {}, 'Filters')}
                  </span>
                  <ChevronDown
                    className={cn('h-4 w-4 transition-transform', filtersOpen ? 'rotate-180' : 'rotate-0')}
                  />
                </Button>
              </CollapsibleTrigger>

              <CollapsibleContent forceMount className="w-full lg:w-auto lg:flex-1 lg:min-w-0 order-3 lg:order-1 data-[state=closed]:hidden lg:data-[state=closed]:!block">
                <TicketFlowFilters
                  filters={snapshot.filters}
                  availableOrigins={AVAILABLE_ORIGINS}
                  availableOwners={availableOwners}
                  onFiltersChange={handleFiltersChange}
                  onClear={handleClearFilters}
                />
              </CollapsibleContent>

              <div className="flex flex-wrap items-center gap-2 ml-auto lg:ml-0 lg:pt-0 order-2 lg:order-2">
                <Button
                  variant="default"
                  size="sm"
                  className="h-8 px-2 gap-1"
                  onClick={() => setNewTicketModalOpen(true)}
                >
                  <Ticket className="h-3 w-3" />
                  <span className="text-xs font-medium">
                    {t('dashboard.newTicket.button', {}, 'New Ticket')}
                  </span>
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 px-2 gap-1"
                  onClick={handleRefresh}
                >
                  <RefreshCw className="h-3 w-3" />
                  <span className="text-xs font-medium">
                    {t('dashboard.tasks.actions.refresh', {}, 'Refresh')}
                  </span>
                </Button>
              </div>
            </div>
          </Collapsible>
        </CardHeader>
        <CardContent className="p-2 space-y-3 pt-2 flex-1 flex flex-col min-h-0 overflow-hidden">

          <div className="w-full flex-1 flex flex-col min-h-0">
            <div className="flex-1 min-h-0 overflow-x-auto">
              <div className="flex gap-0 h-full" style={{ width: '100%', maxWidth: '100%' }}>
                {flowColumns.map(({ stage, tickets: stageTickets }) => (
                  <TicketFlowColumn
                    key={stage}
                    stage={stage}
                    tickets={stageTickets}
                    selectedTicketId={ticketWfIdOverride ?? (selectedTaskId ? (() => {
                      const task = tasks.find((t) => t.id === selectedTaskId)
                      return task ? resolveTicketId(task) : null
                    })() : null)}
                    onSelectTicket={handleSelectTicket}
                    isLoading={false}
                    animationsEnabled={snapshot.settings.animationsEnabled}
                    recentTicketIds={recentTicketIds}
                    recentlyUpdatedTicketIds={recentlyUpdatedTicketIds}
                    movingTicketIds={movingTicketIds}
                    finishingTicketIds={flowFinishingTicketIds}
                  />
                ))}
              </div>
            </div>
          </div>

          <CompletedTasksDropdown
            tickets={flowFinishedTickets}
            onLoadMore={handleLoadMoreCompleted}
            isLoading={false}
            animationsEnabled={snapshot.settings.animationsEnabled}
            onSelectTicket={handleSelectTicket}
            selectedTicketId={ticketWfIdOverride ?? (selectedTaskId ? (() => {
              const task = tasks.find((t) => t.id === selectedTaskId)
              return task ? resolveTicketId(task) : null
            })() : null)}
          />
        </CardContent>
      </Card>

      <TicketDetailDialog
        open={Boolean(selectedWorkflowId)}
        workflowId={selectedWorkflowId}
        onClose={handleCloseTicketDialog}
        onViewInReview={handleViewInReview}
        onNavigateToTask={onNavigateToTask}
        onRefreshTickets={handleRefresh}
        timelineManager={timelineManager}
        getFallbackTasksForWorkflow={(id) => tasksByWorkflow.get(id) ?? []}
        onClaudeLogin={onClaudeLogin}
        isClaudeLoginInProgress={isClaudeLoginInProgress}
      />

      <NewTicketModal
        open={newTicketModalOpen}
        onOpenChange={setNewTicketModalOpen}
        onTicketCreated={handleNewTicketCreated}
        isAdmin={isAdmin}
      />
    </div>
  )
}

export const TicketFlowKanban = TicketFlowTab
export type TicketFlowKanbanProps = TicketFlowTabProps
export default TicketFlowTab
