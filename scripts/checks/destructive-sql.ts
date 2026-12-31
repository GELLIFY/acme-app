const name = String.raw`(?!COLUMN\b)(?:"[^"]*"|\w+)`;
const breakpoint = "--> statement-breakpoint";

const rules: { pattern: RegExp; reason: string }[] = [
  {
    pattern: /\bDROP\s+(?:TABLE|SCHEMA|(?:MATERIALIZED\s+)?VIEW|TYPE)\b/i,
    reason: "drops something the old version may still use",
  },
  {
    // COLUMN is optional in SQL, so this names what else ALTER TABLE can drop
    pattern:
      /\bALTER\s+TABLE\b[^]*\bDROP\b(?!\s+(?:CONSTRAINT|DEFAULT|NOT\s+NULL|IDENTITY|EXPRESSION)\b)/i,
    reason: "drops a column the old version may still use",
  },
  {
    pattern:
      /\bALTER\b(?!\s+INDEX\b)[^]*\b(?:RENAME\b(?!\s+CONSTRAINT\b)|SET\s+SCHEMA\b)/i,
    reason: "renames something the old version still looks for by its old name",
  },
  {
    pattern: new RegExp(
      String.raw`\bALTER\b(?!\s+TABLE\b)\s+(?:COLUMN\s+)?${name}\s+(?:SET\s+DATA\s+)?TYPE\b`,
      "i",
    ),
    reason: "changes the type of a column the old version reads and writes",
  },
];

// Alone on its line: after a statement, it would look like it belongs to that one
const allowed = /^[ \t]*--[ \t]*allow-destructive:[ \t]*\S/m;

const blank = (text: string) => text.replace(/[^\n]/g, " ");

/**
 * Splits SQL into its code and its `--` comments, so words in comments, texts and quoted names don't
 * count as SQL. Both keep every character in its place. Drizzle's breakpoints become a `;`, because
 * they end a statement too.
 */
function separate(sql: string): { code: string; comments: string } {
  let comments = "";
  let end = 0;
  const code = sql.replace(
    /--[^\n]*|\$([a-z_]\w*)?\$[^]*?\$\1\$|\/\*[^]*?\*\/|\bE'(?:[^'\\]|\\[^]|'')*'|'(?:[^']|'')*'|"(?:[^"]|"")*"/gi,
    (token, tag: string | undefined, start: number) => {
      comments += blank(sql.slice(end, start));
      end = start + token.length;
      if (token.startsWith("$")) {
        // Can be code that runs, as in DO $$ ... $$, so look inside
        const edge = " ".repeat((tag?.length ?? 0) + 2);
        const body = separate(token.slice(edge.length, -edge.length));
        comments += edge + body.comments + edge;
        return edge + body.code + edge;
      }
      if (token.startsWith("--")) {
        comments += token;
        const at = token.indexOf(breakpoint);
        return at < 0
          ? blank(token)
          : `${blank(token.slice(0, at))};${blank(token.slice(at + 1))}`;
      }
      comments += blank(token);
      return token.startsWith('"')
        ? `"${"_".repeat(token.length - 2)}"`
        : blank(token);
    },
  );
  return { code, comments: comments + blank(sql.slice(end)) };
}

/** The statements that break the version still running, except those allowed on purpose. */
export function findDestructive(sql: string) {
  const { code, comments } = separate(sql);
  const found: { line: number; statement: string; reason: string }[] = [];
  let start = 0;
  for (const part of code.split(";")) {
    const end = start + part.length;
    const rule = rules.find(({ pattern }) => pattern.test(part));
    // The `;` before keeps a comment after the previous statement from being alone on its line
    const comment = (start > 0 ? ";" : "") + comments.slice(start, end);
    if (rule && !allowed.test(comment)) {
      const first = start + part.search(/\S/);
      found.push({
        line: sql.slice(0, first).split("\n").length,
        statement: sql.slice(first, end).trim().replace(/\s+/g, " "),
        reason: rule.reason,
      });
    }
    start = end + 1;
  }
  return found;
}
