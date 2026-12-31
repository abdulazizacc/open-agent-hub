import { formatDateTime } from '../../lib/format'
import { agentProvider } from '../../providers/AgentProvider'
import type { ConversationMessage } from '../../types'
import { ExpandableText } from '../ExpandableText'
import { ExternalLinkIcon } from '../Icons'

export function SimpleAgentMessage({ message }: { message: ConversationMessage }) {
  return (
    <article className="message message-agent" aria-label="Agent message">
      <span className="message-avatar agent-avatar" aria-hidden="true">
        OA
      </span>
      <div className="message-body">
        <div className="message-meta">
          <span className="message-author">{agentProvider.label}</span>
          <span aria-hidden="true">·</span>
          <time dateTime={message.createdAt}>{formatDateTime(message.createdAt)}</time>
        </div>
        <div className="message-bubble agent-bubble">
          <ExpandableText text={message.content} className="message-text" />
          {message.run?.runUrl || message.run?.pullRequest ? (
            <div className="task-card-links">
              {message.run.runUrl ? (
                <a
                  className="text-link inline-link"
                  href={message.run.runUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  Open GitHub Actions run
                  <ExternalLinkIcon width={14} height={14} />
                </a>
              ) : null}
              {message.run.pullRequest ? (
                <a
                  className="text-link inline-link"
                  href={message.run.pullRequest.url}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  Open pull request
                  <ExternalLinkIcon width={14} height={14} />
                </a>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </article>
  )
}
