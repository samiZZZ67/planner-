const SAFE_COLOR_REGEX =
  /^(#[0-9a-f]{3,8}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)|rgba\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*(?:0|1|0?\.\d+)\s*\)|transparent|[a-z]{3,20})$/i;

const TOKEN_PATTERN =
  '(<\\/?(?:b|strong|i|em|u|s|code|mark|font|span|p|div)\\b[^>]*>|<br\\s*\\/?>)';

export interface RichTextStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  color?: string;
  backgroundColor?: string;
}

export interface RichTextRun extends RichTextStyle {
  text: string;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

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

interface StyleFrame {
  tag: string;
  style: RichTextStyle;
}

/**
 * Splits stored Notes / Diary HTML safely into lines of styled inline runs.
 * Preserves bold, italic, underline, strikethrough, highlight, text color, and line breaks.
 * Drops executable tags cleanly so arbitrary HTML cannot execute in print views.
 */
export function parseRichTextToLines(rawHtml?: string | null): RichTextRun[][] {
  if (!rawHtml) return [];

  const sanitized = rawHtml
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '');

  const lines: RichTextRun[][] = [[]];
  const stack: StyleFrame[] = [{ tag: 'root', style: {} }];

  const currentStyle = (): RichTextStyle => {
    const merged: RichTextStyle = {};
    for (const frame of stack) {
      if (frame.style.bold) merged.bold = true;
      if (frame.style.italic) merged.italic = true;
      if (frame.style.underline) merged.underline = true;
      if (frame.style.strike) merged.strike = true;
      if (frame.style.code) merged.code = true;
      if (frame.style.color && frame.style.color !== 'inherit') merged.color = frame.style.color;
      if (frame.style.backgroundColor && frame.style.backgroundColor !== 'transparent') {
        merged.backgroundColor = frame.style.backgroundColor;
      }
    }
    return merged;
  };

  const pushNewline = () => {
    lines.push([]);
  };

  const pushTextChunk = (rawChunk: string) => {
    const decoded = decodeHtmlEntities(rawChunk).replace(/\r\n/g, '\n');
    const parts = decoded.split('\n');
    parts.forEach((part, idx) => {
      if (idx > 0) {
        pushNewline();
      }
      if (!part) return;
      const style = currentStyle();
      const targetLine = lines[lines.length - 1];
      const prev = targetLine[targetLine.length - 1];
      if (
        prev &&
        prev.bold === style.bold &&
        prev.italic === style.italic &&
        prev.underline === style.underline &&
        prev.strike === style.strike &&
        prev.code === style.code &&
        prev.color === style.color &&
        prev.backgroundColor === style.backgroundColor
      ) {
        prev.text += part;
      } else {
        targetLine.push({ text: part, ...style });
      }
    });
  };

  let lastIndex = 0;
  const tokenRegex = new RegExp(TOKEN_PATTERN, 'gi');
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(sanitized)) !== null) {
    if (match.index > lastIndex) {
      pushTextChunk(sanitized.slice(lastIndex, match.index));
    }
    const rawTag = match[0];
    lastIndex = tokenRegex.lastIndex;

    if (/^<br\s*\/?>$/i.test(rawTag)) {
      pushNewline();
      continue;
    }

    const closing = /^<\/([a-z]+)/i.exec(rawTag);
    if (closing) {
      const targetTag = closing[1].toLowerCase();
      if (targetTag === 'div' || targetTag === 'p') {
        if (lines[lines.length - 1].length > 0) {
          pushNewline();
        }
      }
      if (stack.length > 1 && stack[stack.length - 1].tag === targetTag) {
        stack.pop();
      } else {
        for (let i = stack.length - 1; i >= 1; i--) {
          if (stack[i].tag === targetTag) {
            stack.splice(i, stack.length - i);
            break;
          }
        }
      }
      continue;
    }

    const opening = /^<([a-z]+)\b([^>]*)>$/i.exec(rawTag);
    if (!opening) continue;
    const tagName = opening[1].toLowerCase();
    const attrs = opening[2] || '';

    if (tagName === 'div' || tagName === 'p') {
      if (lines[lines.length - 1].length > 0) {
        pushNewline();
      }
      stack.push({ tag: tagName, style: {} });
      continue;
    }

    const frameStyle: RichTextStyle = {};
    if (tagName === 'b' || tagName === 'strong') frameStyle.bold = true;
    else if (tagName === 'i' || tagName === 'em') frameStyle.italic = true;
    else if (tagName === 'u') frameStyle.underline = true;
    else if (tagName === 's') frameStyle.strike = true;
    else if (tagName === 'code') frameStyle.code = true;
    else if (tagName === 'mark') {
      frameStyle.color = extractSafeColor(attrs);
      frameStyle.backgroundColor = extractSafeBackgroundColor(attrs) || '#FEF08A';
    } else if (tagName === 'span' || tagName === 'font') {
      frameStyle.color = extractSafeColor(attrs);
      frameStyle.backgroundColor = extractSafeBackgroundColor(attrs);
    }
    stack.push({ tag: tagName, style: frameStyle });
  }

  if (lastIndex < sanitized.length) {
    pushTextChunk(sanitized.slice(lastIndex));
  }

  while (lines.length > 0 && lines[lines.length - 1].length === 0) {
    lines.pop();
  }

  return lines;
}

export function stripRichTextToPlain(rawHtml?: string | null): string {
  const lines = parseRichTextToLines(rawHtml);
  return lines
    .map(line => line.map(run => run.text).join(''))
    .join('\n')
    .replace(/\u00A0/g, ' ')
    .trim();
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderRichTextToSafeHtml(rawHtml?: string | null): string {
  const lines = parseRichTextToLines(rawHtml);
  if (lines.length === 0) return '';

  return lines
    .map(line => {
      if (line.length === 0) return '<br />';
      return line
        .map(run => {
          let html = escapeHtml(run.text);
          const styles: string[] = [];
          if (run.color) {
            styles.push(`color:${escapeHtml(run.color)}`);
            if (/^#fff(?:fff)?$/i.test(run.color.trim()) && !run.backgroundColor) {
              styles.push('background-color:#2F472D;padding:0 3px;border-radius:3px');
            }
          }
          if (run.backgroundColor) {
            styles.push(`background-color:${escapeHtml(run.backgroundColor)};padding:0 2px;border-radius:3px`);
          }
          if (run.code) {
            html = `<code>${html}</code>`;
          }
          if (run.strike) html = `<s>${html}</s>`;
          if (run.underline) html = `<u>${html}</u>`;
          if (run.italic) html = `<em>${html}</em>`;
          if (run.bold) html = `<strong>${html}</strong>`;
          if (styles.length > 0) {
            html = `<span style="${styles.join(';')}">${html}</span>`;
          }
          return html;
        })
        .join('');
    })
    .join('<br />');
}
