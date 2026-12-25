import { useId, useState } from 'react'

interface ExpandableTextProps {
  text: string
  className?: string
  previewLength?: number
}

export function ExpandableText({
  text,
  className = '',
  previewLength = 220,
}: ExpandableTextProps) {
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  const needsExpansion = text.length > previewLength
  const breakAt = text.lastIndexOf(' ', previewLength)
  const preview = text.slice(0, breakAt > previewLength * 0.6 ? breakAt : previewLength).trimEnd()

  return (
    <div className="expandable-text">
      <p id={id} className={className || undefined}>
        {needsExpansion && !expanded ? `${preview}…` : text}
      </p>
      {needsExpansion ? (
        <button
          type="button"
          className="expandable-text-toggle"
          aria-controls={id}
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? 'Show less' : 'Read more'}
        </button>
      ) : null}
    </div>
  )
}
