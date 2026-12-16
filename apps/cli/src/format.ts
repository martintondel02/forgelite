/**
 * Human-readable output. Formatting is deliberately defensive: responses from
 * an older/newer server may omit fields, and a CLI should not crash while
 * printing them. `--json` paths bypass this module and print server payloads.
 */

import type {
  AgentTask,
  AgentTaskEvent,
  AgentTaskListResponse,
} from './types.ts'

function text(value: unknown, fallback = '-'): string {
  if (typeof value === 'string' && value.length > 0) return value
  return fallback
}

function singleLine(value: unknown, fallback = '-'): string {
  const raw = text(value, fallback)
  return raw.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()
}

function statusText(task: AgentTask): string {
  return typeof task.status === 'string' && task.status.length > 0 ? task.status : 'unknown'
}

function prText(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? `#${value}` : '-'
}

function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value
  return `${value.slice(0, Math.max(0, maxLength - 1))}\u2026`
}

function renderTable(
  headers: readonly string[],
  rows: ReadonlyArray<readonly string[]>,
  maxWidths: readonly number[],
): string {
  const widths = headers.map((header, index) => {
    let width = header.length
    for (const row of rows) width = Math.max(width, (row[index] ?? '').length)
    return Math.min(width, maxWidths[index] ?? 40)
  })
  const formatRow = (cells: readonly string[]): string =>
    cells
      .map((cell, index) => truncate(cell, widths[index] ?? 40).padEnd(widths[index] ?? 40))
      .join('  ')
      .trimEnd()
  const lines = [formatRow(headers)]
  lines.push(widths.map((width) => '-'.repeat(width)).join('  '))
  for (const row of rows) lines.push(formatRow(row))
  return lines.join('\n')
}

export function formatTaskList(response: AgentTaskListResponse): string {
  const items = Array.isArray(response.items) ? response.items : []
  if (items.length === 0) return 'No tasks found.'
  const rows = items.map((task) => [
    text(task.id),
    statusText(task),
    text(task.repo),
    prText(task.prNumber),
    text(task.updatedAt),
    singleLine(task.title),
  ])
  const table = renderTable(
    ['ID', 'STATUS', 'REPO', 'PR', 'UPDATED', 'TITLE'],
    rows,
    [30, 10, 32, 6, 20, 50],
  )
  const suffix = items.length === 1 ? 'task' : 'tasks'
  const generated = typeof response.generatedAt === 'string' ? ` (generated ${response.generatedAt})` : ''
  return `${table}\n${items.length} ${suffix}${generated}`
}

export function formatTaskSummary(task: AgentTask): string {
  const lines = [`Task ${text(task.id)} (${statusText(task)})`]
  lines.push(`  Title:   ${singleLine(task.title)}`)
  if (typeof task.agent === 'string' && task.agent.length > 0) lines.push(`  Agent:   ${task.agent}`)
  if (typeof task.repo === 'string' && task.repo.length > 0) lines.push(`  Repo:    ${task.repo}`)
  lines.push(`  Branch:  ${text(task.branch)}`)
  lines.push(`  PR:      ${prText(task.prNumber)}`)
  if (typeof task.summary === 'string' && task.summary.length > 0) {
    lines.push(`  Summary: ${task.summary}`)
  }
  return lines.join('\n')
}

function formatEvent(event: AgentTaskEvent): string {
  const at = text(event.at)
  const status = typeof event.status === 'string' && event.status.length > 0 ? event.status : 'note'
  return `  ${at} [${status}] ${singleLine(event.message, '')}`
}

export function formatTaskDetails(task: AgentTask): string {
  const lines = [formatTaskSummary(task)]
  if (typeof task.login === 'string' && task.login.length > 0) lines.push(`  Login:   ${task.login}`)
  if (typeof task.createdAt === 'string' && task.createdAt.length > 0) {
    lines.push(`  Created: ${task.createdAt}`)
  }
  if (typeof task.updatedAt === 'string' && task.updatedAt.length > 0) {
    lines.push(`  Updated: ${task.updatedAt}`)
  }
  const events = Array.isArray(task.events) ? task.events : []
  if (events.length === 0) {
    lines.push('  Timeline: (no events)')
  } else {
    lines.push('  Timeline:')
    for (const event of events) lines.push(formatEvent(event))
  }
  return lines.join('\n')
}

export interface StatusView {
  url: string
  login: string
  agent?: string
  repo?: string
  gitUrl?: string
  taskId?: string
  taskSource?: string
  usage: boolean
}

export function formatStatus(view: StatusView): string {
  const lines = [
    `Server:         ${view.url}`,
    `Login:          ${view.login} (verified via whoami)`,
    `Agent mode:     ${view.agent !== undefined ? `on (${view.agent})` : 'off'}`,
    `Repository:     ${view.repo ?? '(not set)'}`,
    `Git URL:        ${view.gitUrl ?? '(not set)'}`,
    `Active task:    ${view.taskId !== undefined ? `${view.taskId}${view.taskSource !== undefined ? ` (${view.taskSource})` : ''}` : '(none)'}`,
    `Usage reporting: ${view.usage ? 'on' : 'off'}`,
  ]
  return lines.join('\n')
}
