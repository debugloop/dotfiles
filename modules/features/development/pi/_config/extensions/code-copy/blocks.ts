import { Marked } from "@earendil-works/pi-tui";

interface CodeToken {
  type: "code";
  raw: string;
  text: string;
  lang?: string | undefined;
}

const parser = new Marked();

export function isCodeToken(token: unknown): token is CodeToken {
  return (
    typeof token === "object" &&
    token !== null &&
    "type" in token &&
    token.type === "code" &&
    "text" in token &&
    typeof token.text === "string" &&
    "raw" in token &&
    typeof token.raw === "string" &&
    (!("lang" in token) ||
      token.lang === undefined ||
      typeof token.lang === "string")
  );
}

export function codeKey(token: CodeToken): string {
  return JSON.stringify([token.raw, token.lang ?? "", token.text]);
}

function blocks(markdown: string): CodeToken[] {
  const result: CodeToken[] = [];
  parser.walkTokens(parser.lexer(markdown), (token) => {
    if (isCodeToken(token)) result.push(token);
  });
  return result;
}

export function codeSources(
  markdown: string,
): ReadonlyMap<string, string | null> {
  const original = blocks(markdown);
  // Pi expands tabs before parsing. Match its tokens while retaining the original code body.
  const rendered = markdown.includes("\t")
    ? blocks(markdown.replace(/\t/g, "   "))
    : original;
  const sources = new Map<string, string | null>();
  if (original.length !== rendered.length) return sources;
  for (const [index, token] of rendered.entries()) {
    const source = original[index];
    if (!source) continue;
    const key = codeKey(token);
    const previous = sources.get(key);
    sources.set(
      key,
      previous === undefined || previous === source.text ? source.text : null,
    );
  }
  return sources;
}
