import { mentionTitle, nodeFinding, type WorkbenchNode } from '../lib/model.ts';
import { useWorkbench } from '../store.ts';

const MENTION = /@「([^」]{1,80})」/g;

interface Part { text: string; title?: string }

function parts(value: string): Part[] {
  const out: Part[] = [];
  let cursor = 0;
  for (const match of value.matchAll(MENTION)) {
    const index = match.index ?? 0;
    if (index > cursor) out.push({ text: value.slice(cursor, index) });
    out.push({ text: match[0], title: match[1] });
    cursor = index + match[0].length;
  }
  if (cursor < value.length) out.push({ text: value.slice(cursor) });
  return out;
}

function legacyMentionTitle(node: WorkbenchNode): string {
  const value = node.data.question || nodeFinding(node.data);
  return value.replace(/\s+/g, ' ').trim().slice(0, 40) || '—';
}

function findMention(title: string, nodes: WorkbenchNode[]): WorkbenchNode | undefined {
  return nodes.find((node) => mentionTitle(node) === title)
    ?? nodes.find((node) => mentionTitle(node).startsWith(title) || title.startsWith(mentionTitle(node)))
    ?? nodes.find((node) => legacyMentionTitle(node) === title)
    ?? nodes.find((node) => legacyMentionTitle(node).startsWith(title) || title.startsWith(legacyMentionTitle(node)));
}

/** Renders @「node」 markers as real focus targets. A mention that no longer
 *  matches a live node stays readable text; it never invents a target. */
export function MentionText({ text, className = '' }: { text: string; className?: string }) {
  if (!text.includes('@「')) return <>{text}</>;
  return (
    <span className={className}>
      {parts(text).map((part, index) => part.title === undefined ? (
        <span key={`${part.text}-${index}`}>{part.text}</span>
      ) : (
        <button
          key={`${part.text}-${index}`}
          type="button"
          className="wb-mention nodrag"
          title={`定位：${part.title}`}
          onClick={(event) => {
            event.stopPropagation();
            const node = findMention(part.title as string, useWorkbench.getState().nodes);
            if (node !== undefined) useWorkbench.getState().focusNode(node.id);
          }}
        >
          {part.text}
        </button>
      ))}
    </span>
  );
}
