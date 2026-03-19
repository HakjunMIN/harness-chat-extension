import type { TurnPlanStep } from "../protocol/v2/TurnPlanStep";

export type CommandOutputDisplayMode = "stream" | "summary";

/**
 * Convert HTML-like tags commonly found in server output to Markdown equivalents.
 * VS Code's chat view does not render raw HTML, so tags like <details>, <summary>,
 * <b>, <pre>, etc. would appear as literal text. This function converts them into
 * their Markdown counterparts.
 */
export function htmlToMarkdown(text: string): string {
  let result = text;

  result = result.replace(
    /<details>\s*<summary>(.*?)<\/summary>([\s\S]*?)<\/details>/gi,
    (_match, summary, content) => {
      const trimmedContent = (content as string).trim();
      return `\n**${(summary as string).trim()}**\n${trimmedContent}\n`;
    },
  );

  result = result.replace(/<summary>(.*?)<\/summary>/gi, '**$1**');
  result = result.replace(/<\/?details>/gi, '');
  result = result.replace(/<(?:b|strong)>(.*?)<\/(?:b|strong)>/gi, '**$1**');
  result = result.replace(/<(?:i|em)>(.*?)<\/(?:i|em)>/gi, '*$1*');
  result = result.replace(/<code>(.*?)<\/code>/gi, '`$1`');
  result = result.replace(/<pre>([\s\S]*?)<\/pre>/gi, '\n```\n$1\n```\n');
  result = result.replace(/<br\s*\/?>/gi, '\n');
  result = result.replace(/<p>([\s\S]*?)<\/p>/gi, '\n$1\n');
  result = result.replace(/<a\s+href="([^"]*)"[^>]*>(.*?)<\/a>/gi, '[$2]($1)');
  result = result.replace(/<\/?[ou]l>/gi, '');
  result = result.replace(/<li>(.*?)<\/li>/gi, '- $1\n');
  result = result.replace(/<h1>(.*?)<\/h1>/gi, '# $1');
  result = result.replace(/<h2>(.*?)<\/h2>/gi, '## $1');
  result = result.replace(/<h3>(.*?)<\/h3>/gi, '### $1');
  result = result.replace(/<h4>(.*?)<\/h4>/gi, '#### $1');
  result = result.replace(/<h5>(.*?)<\/h5>/gi, '##### $1');
  result = result.replace(/<h6>(.*?)<\/h6>/gi, '###### $1');
  result = result.replace(/<hr\s*\/?>/gi, '\n---\n');
  result = result.replace(/<blockquote>([\s\S]*?)<\/blockquote>/gi, (_m, c) => {
    const quoted = (c as string)
      .trim()
      .split('\n')
      .map((line: string) => `> ${line}`)
      .join('\n');
    return `\n${quoted}\n`;
  });

  return result;
}

export function countTextLines(text: string): number {
  if (text.length === 0) {
    return 0;
  }

  const normalized = text.replace(/\r\n/g, "\n");
  const lineCount = normalized.split("\n").length;
  return normalized.endsWith("\n") ? lineCount - 1 : lineCount;
}

export function getCommandOutputDisplayMode(command: string): CommandOutputDisplayMode {
  const normalized = command.trim();

  const readCommandPatterns = [
    /(^|[|&;(]\s*)(?:env\s+)?(?:command\s+)?(?:cat|nl|sed|awk|head|tail|bat|grep|rg)\b/,
    /(^|[|&;(]\s*)git\s+(?:show|diff|blame)\b/,
  ];

  return readCommandPatterns.some((pattern) => pattern.test(normalized)) ? "summary" : "stream";
}

export function truncateOutputForChat(
  text: string,
  maxLines = 40,
  maxChars = 4000,
): { text: string; truncated: boolean; totalLines: number } {
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const visibleLines = normalized.endsWith("\n") ? lines.slice(0, -1) : lines;
  const limitedByLines = visibleLines.slice(0, maxLines);
  let truncated = visibleLines.length > maxLines;
  let truncatedText = limitedByLines.join("\n");

  if (truncatedText.length > maxChars) {
    truncatedText = truncatedText.slice(0, maxChars);
    truncated = true;
  }

  return {
    text: truncatedText,
    truncated,
    totalLines: visibleLines.length,
  };
}

export function renderPlanSteps(steps: TurnPlanStep[], explanation: string | null): string {
  const lines: string[] = [];
  if (explanation) {
    lines.push(`**Plan:** ${explanation}\n`);
  }
  for (const step of steps) {
    const icon =
      step.status === "completed" ? "✅" : step.status === "inProgress" ? "🔄" : "⬜";
    lines.push(`${icon} ${step.step}`);
  }
  return lines.join("\n");
}
