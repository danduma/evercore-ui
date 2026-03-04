import React, { useMemo } from 'react'
import { cn } from '../internal/utils/cn'

interface MarkdownMessageProps {
  content: string
  className?: string
}

const codeFencePattern = /```([\s\S]*?)```/g
const inlineCodePattern = /`([^`]+)`/g

const renderInlineCode = (value: string): React.ReactNode[] => {
  const nodes: React.ReactNode[] = []
  let lastIndex = 0
  let match = inlineCodePattern.exec(value)

  while (match) {
    const start = match.index
    const end = start + match[0].length

    if (start > lastIndex) {
      nodes.push(value.slice(lastIndex, start))
    }

    nodes.push(
      <code
        key={`inline-code-${start}`}
        className="rounded bg-muted px-1 py-0.5 font-mono text-xs"
      >
        {match[1]}
      </code>,
    )

    lastIndex = end
    match = inlineCodePattern.exec(value)
  }

  if (lastIndex < value.length) {
    nodes.push(value.slice(lastIndex))
  }

  inlineCodePattern.lastIndex = 0
  return nodes
}

export const MarkdownMessage: React.FC<MarkdownMessageProps> = ({ content, className }) => {
  const sections = useMemo(() => {
    const parts: Array<{ type: 'text' | 'code'; value: string }> = []
    let lastIndex = 0
    let match = codeFencePattern.exec(content)

    while (match) {
      const start = match.index
      const end = start + match[0].length

      if (start > lastIndex) {
        parts.push({ type: 'text', value: content.slice(lastIndex, start) })
      }
      parts.push({ type: 'code', value: match[1] })
      lastIndex = end
      match = codeFencePattern.exec(content)
    }

    if (lastIndex < content.length) {
      parts.push({ type: 'text', value: content.slice(lastIndex) })
    }

    codeFencePattern.lastIndex = 0
    return parts
  }, [content])

  return (
    <div className={cn('text-sm leading-relaxed', className)}>
      {sections.map((section, index) =>
        section.type === 'code' ? (
          <pre key={`code-${index}`} className="my-2 overflow-x-auto rounded-md bg-muted p-3">
            <code className="font-mono text-xs">{section.value.trim()}</code>
          </pre>
        ) : (
          <p key={`text-${index}`} className="mb-2 whitespace-pre-wrap break-words last:mb-0">
            {renderInlineCode(section.value)}
          </p>
        ),
      )}
    </div>
  )
}

