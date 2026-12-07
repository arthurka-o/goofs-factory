const DEFAULT_MAX_LINES = 2;
const DEFAULT_MAX_CHARS = 200;

const TOOL_DIRECTIVE =
  /^\s*\*?\s*(?:eslint-(?:disable|enable)(?:-next-line|-line)?\b|globals?\b|exported\b|prettier-ignore\b|istanbul\s+ignore\b|c8\s+ignore\b|@ts-(?:ignore|expect-error|nocheck)\b|@vite-ignore\b|@license\b|@preserve\b|sourceMappingURL=|#__PURE__\b|@__PURE__\b)/;

function isDirective(comment) {
  return TOOL_DIRECTIVE.test(comment.value);
}

function proseOf(comment, sourceCode) {
  if (comment.type === "Line") return [sourceCode.getText(comment).slice(2)];

  const rows = sourceCode.getText(comment).split("\n");
  if (rows.length === 1) return [rows[0].replace(/^\/\*+/, "").replace(/\*+\/$/, "")];

  const lines = [];
  for (const [index, row] of rows.entries()) {
    let text = row;
    if (index === 0) {
      text = text.replace(/^\s*\/\*+/, "");
      if (text.trim() === "") continue;
    }
    if (index === rows.length - 1) text = text.replace(/\*+\/\s*$/, "");
    lines.push(text.replace(/^\s*\*+\s?/, ""));
  }
  return lines;
}

/**
 * A JSDoc tag line is metadata, not prose: the declaration emitter reads `@example` off it,
 * and a tag cannot be folded into a sentence.
 */
function isTag(line) {
  return line.trim().startsWith("@");
}

/**
 * Groups the comments in a file into the blocks a reader sees: adjacent comments with nothing
 * but whitespace between them are one block, and a tool directive stands alone.
 */
export function findCommentBlocks(sourceCode) {
  const groups = [];
  let group = null;
  let previousEnd = 0;

  for (const comment of sourceCode.getAllComments()) {
    if (isDirective(comment)) {
      group = null;
      previousEnd = comment.range[1];
      continue;
    }
    const gap = sourceCode.text.slice(previousEnd, comment.range[0]);
    if (group && gap.trim() === "") {
      group.push(comment);
    } else {
      group = [comment];
      groups.push(group);
    }
    previousEnd = comment.range[1];
  }

  return groups.map((comments) => {
    const prose = comments.flatMap((comment) => proseOf(comment, sourceCode));
    const content = prose.map((line) => line.trim()).filter((line) => line !== "");
    const spoken = content.filter((line) => !isTag(line));
    return {
      comments,
      start: comments[0].range[0],
      end: comments[comments.length - 1].range[1],
      line: comments[0].loc.start.line,
      lines: spoken.length,
      chars: spoken.join("\n").length,
      tags: content.length - spoken.length,
      text: sourceCode.text.slice(comments[0].range[0], comments[comments.length - 1].range[1]),
    };
  });
}

export const noLongComments = {
  meta: {
    type: "suggestion",
    docs: {
      description: "Keep a comment block to a short, few lines.",
      recommended: true,
    },
    schema: [
      {
        type: "object",
        properties: {
          maxLines: { type: "integer", minimum: 1 },
          maxChars: { type: "integer", minimum: 1 },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      tooLong:
        "Comment block: {{lines}} lines, {{chars}} characters. Bring it to {{maxLines}} lines and {{maxChars}} characters — keep what the code cannot say, drop the rest.",
    },
  },

  create(context) {
    const { maxLines = DEFAULT_MAX_LINES, maxChars = DEFAULT_MAX_CHARS } = context.options[0] ?? {};
    const sourceCode = context.sourceCode;

    for (const block of findCommentBlocks(sourceCode)) {
      if (block.lines > maxLines || block.chars > maxChars) {
        context.report({
          loc: { start: block.comments[0].loc.start, end: block.comments[block.comments.length - 1].loc.end },
          messageId: "tooLong",
          data: { lines: block.lines, chars: block.chars, maxLines, maxChars },
        });
      }
    }

    return {};
  },
};
