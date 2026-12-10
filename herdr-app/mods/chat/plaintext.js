// Markdown as one line of the text it stands for (t3code's subagentDisplay): an agent
// card's header shows a prompt the agent wrote, often Markdown.

// Headings and bullets are read per line, so they go before the lines are joined: after
// that a `#` in a sentence would look like a heading.
function markdownText(markdown) {
  return markdown
    .replace(/!?\[([^\]]+)\]\((?:\\.|[^\\()]|\((?:\\.|[^\\()])*\))*\)/g, "$1")
    .replace(/^[ \t]*[-*][ \t]+/gm, "")
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+(?=\S)/gm, "")
    // Odd parts are code spans, where `*` and `_` are literal.
    .split(/(`[^`\n]+`)/)
    .map((part, i) => i % 2 === 1
      ? part.slice(1, -1)
      : part
        .replace(/`/g, "")
        // Delimiters must hug words, which leaves globs, products and snake_case alone.
        .replace(/(?<![\w*\\/])(\*{2,3})(?=[^\s*/])([^\n]+?)(?<=[^\s*/])\1(?![\w*/])/g, "$2")
        .replace(/(?<![\w*\\/])([*_])(?=[\p{L}\p{N}"'(])([^*_\n]+?)(?<=[^\s*_/])\1(?![\w*/])/gu, "$2"))
    .join("");
}

export function plainLine(markdown) {
  return markdown ? markdownText(markdown).replace(/\s+/g, " ").trim() : "";
}
