'use client';

import React from 'react';

const SAFE_COLOR_REGEX =
  /^(#[0-9a-f]{3,8}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)|rgba\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*(?:0|1|0?\.\d+)\s*\)|transparent|[a-z]{3,20})$/i;

const TOKEN_PATTERN =
  '(<\\/?(?:b|strong|i|em|u|s|code|mark|font)\\b[^>]*>|<br\\s*\\/?>|<span\\b[^>]*>|<\\/span>)';

function extractSafeColor(attrs: string): string | undefined {
  const styleMatch = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
  const styleText = styleMatch?.[1] ?? styleMatch?.[2] ?? '';
  const colorMatch = /(?:^|;)\s*color\s*:\s*([^;]+)/i.exec(styleText);
  const candidate = colorMatch?.[1]?.trim();
  if (candidate && SAFE_COLOR_REGEX.test(candidate)) {
    return candidate;
  }
  const attrColorMatch = /\bcolor\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
  const attrCandidate = (attrColorMatch?.[1] ?? attrColorMatch?.[2] ?? attrColorMatch?.[3])?.trim();
  if (attrCandidate && SAFE_COLOR_REGEX.test(attrCandidate)) {
    return attrCandidate;
  }
  return undefined;
}

function extractSafeBackgroundColor(attrs: string): string | undefined {
  const styleMatch = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
  const styleText = styleMatch?.[1] ?? styleMatch?.[2] ?? '';
  const bgMatch = /(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)/i.exec(styleText);
  const candidate = bgMatch?.[1]?.trim();
  if (candidate && SAFE_COLOR_REGEX.test(candidate)) {
    return candidate;
  }
  return undefined;
}

interface StackFrame {
  tag: string;
  color?: string;
  backgroundColor?: string;
  children: React.ReactNode[];
}

/**
 * Safely converts basic inline markup (`<b>`, `<strong>`, `<i>`, `<em>`, `<u>`, `<s>`, `<code>`, `<mark>`, `<br>`,
 * `<font color="...">`, and safe `<span style="color:...;background-color:...">`) into React elements without `dangerouslySetInnerHTML`.
 * Unknown tags or event-handler attributes render literally as plain text.
 */
export function SafeRichText({
  text,
  className,
  style,
}: {
  text?: string | null;
  className?: string;
  style?: React.CSSProperties;
}) {
  if (!text) return null;

  const root: StackFrame = { tag: 'root', children: [] };
  const stack: StackFrame[] = [root];
  let keySeq = 0;

  const pushText = (chunk: string) => {
    if (chunk) {
      stack[stack.length - 1].children.push(chunk);
    }
  };

  const renderFrame = (frame: StackFrame): React.ReactNode => {
    const key = `srt-${keySeq++}`;
    switch (frame.tag) {
      case 'b':
      case 'strong':
        return <strong key={key}>{frame.children}</strong>;
      case 'i':
      case 'em':
        return <em key={key}>{frame.children}</em>;
      case 'u':
        return <u key={key}>{frame.children}</u>;
      case 's':
        return <s key={key}>{frame.children}</s>;
      case 'code':
        return <code key={key}>{frame.children}</code>;
      case 'mark':
        return (
          <mark
            key={key}
            style={{
              backgroundColor: frame.backgroundColor || '#FEF08A',
              color: frame.color || 'inherit',
              padding: '0 2px',
              borderRadius: 3,
            }}
          >
            {frame.children}
          </mark>
        );
      case 'font':
      case 'span': {
        const spanStyle: React.CSSProperties | undefined =
          frame.color || frame.backgroundColor
            ? {
                ...(frame.color ? { color: frame.color } : {}),
                ...(frame.backgroundColor ? { backgroundColor: frame.backgroundColor, padding: '0 2px', borderRadius: 3 } : {}),
              }
            : undefined;
        return (
          <span key={key} style={spanStyle}>
            {frame.children}
          </span>
        );
      }
      default:
        return <React.Fragment key={key}>{frame.children}</React.Fragment>;
    }
  };

  let lastIndex = 0;
  const tokenRegex = new RegExp(TOKEN_PATTERN, 'gi');
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      pushText(text.slice(lastIndex, match.index));
    }
    const rawTag = match[0];
    lastIndex = tokenRegex.lastIndex;

    if (/^<br\s*\/?>$/i.test(rawTag)) {
      stack[stack.length - 1].children.push(<br key={`br-${keySeq++}`} />);
      continue;
    }

    const closing = /^<\/([a-z]+)/i.exec(rawTag);
    if (closing) {
      const targetTag = closing[1].toLowerCase();
      if (stack.length > 1 && stack[stack.length - 1].tag === targetTag) {
        const completed = stack.pop()!;
        stack[stack.length - 1].children.push(renderFrame(completed));
      }
      continue;
    }

    const opening = /^<([a-z]+)\b([^>]*)>$/i.exec(rawTag);
    if (opening) {
      const tagName = opening[1].toLowerCase();
      const attrs = opening[2] || '';
      if (tagName === 'span' || tagName === 'font' || tagName === 'mark') {
        stack.push({
          tag: tagName,
          color: extractSafeColor(attrs),
          backgroundColor: extractSafeBackgroundColor(attrs),
          children: [],
        });
      } else if (!attrs.trim()) {
        stack.push({ tag: tagName, children: [] });
      } else {
        // Ignore attributes on basic formatting tags while still formatting inner text safely.
        stack.push({ tag: tagName, children: [] });
      }
    }
  }

  if (lastIndex < text.length) {
    pushText(text.slice(lastIndex));
  }

  while (stack.length > 1) {
    const dangling = stack.pop()!;
    stack[stack.length - 1].children.push(renderFrame(dangling));
  }

  return (
    <span className={className} style={style}>
      {root.children}
    </span>
  );
}
