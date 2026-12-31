// A column's name and the space after it, which a quoted name doesn't need
const column = String.raw`(?!COLUMN[\s"])(?:(?:U&)?"[^"]*"\s*|[^\s"(),]+\s+)`;
const breakpoint = "--> statement-breakpoint";

const rules: { pattern: RegExp; reason: string }[] = [
  {
    pattern: /\bDROP\s+(?:TABLE|SCHEMA|(?:MATERIALIZED\s+)?VIEW|TYPE)\b/i,
    reason: "drops something the old version may still use",
  },
  {
    pattern: /\bTRUNCATE\b/i,
    reason:
      "deletes data the old version still uses, and a rollback can't undo",
  },
  {
    // COLUMN is optional in SQL, so this names what else ALTER TABLE can drop
    pattern:
      /\bALTER\s+TABLE\b[^]*\bDROP\b(?!\s+(?:CONSTRAINT|DEFAULT|NOT\s+NULL|IDENTITY|EXPRESSION)(?:[\s,"]|$))/i,
    reason: "drops a column the old version may still use",
  },
  {
    pattern:
      /\bALTER\b(?!\s+INDEX\b)[^]*\b(?:RENAME\b(?!\s+CONSTRAINT\b)|SET\s+SCHEMA\b)/i,
    reason: "renames something the old version still looks for by its old name",
  },
  {
    pattern: new RegExp(
      String.raw`\bALTER\b(?!\s+TABLE\s)\s*(?:COLUMN\b\s*)?${column}(?:SET\s+DATA\s+)?TYPE\b`,
      "i",
    ),
    reason: "changes the type of a column the old version reads and writes",
  },
];

// Alone on its line: after a statement, it would look like it belongs to that one
const allowed = /^[ \t]*--[ \t]*allow-destructive:[ \t]*\S/m;

const blank = (text: string) => text.replace(/[^\r\n]/g, " ");

/**
 * Splits SQL into its code and its `--` comments, so words in comments, texts and quoted names don't
 * count as SQL. Both keep every character in its place.
 */
function separate(sql: string): { code: string; comments: string } {
  let comments = "";
  let end = 0;
  const code = sql.replace(
    /--[^\r\n]*|\$([^\s\d$'"(),;][^\s$'"(),;]*)?\$[^]*?\$\1\$|\/\*[^]*?\*\/|\bE'(?:[^'\\]|\\[^]|'')*'|'(?:[^']|'')*'|"(?:[^"]|"")*"/gi,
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
      comments += token.startsWith("--") ? token : blank(token);
      return token.startsWith('"')
        ? `"${"_".repeat(token.length - 2)}"`
        : blank(token);
    },
  );
  return { code, comments: comments + blank(sql.slice(end)) };
}

/** The parts of a file that Drizzle runs one by one, and where they start. */
function splitAtBreakpoints(sql: string) {
  let start = 0;
  return sql.split(breakpoint).map((text) => {
    const piece = { text, start };
    start += text.length + breakpoint.length;
    return piece;
  });
}

/** The statements that break the version still running, except those allowed on purpose. */
export function findDestructive(sql: string) {
  const found: { line: number; statement: string; reason: string }[] = [];
  for (const piece of splitAtBreakpoints(sql)) {
    const { code, comments } = separate(piece.text);
    let start = 0;
    for (const part of code.split(";")) {
      const end = start + part.length;
      const rule = rules.find(({ pattern }) => pattern.test(part));
      // The `;` keeps a comment on the line of the statement before from being alone on its line
      const isFirst = piece.start + start === 0;
      const comment = (isFirst ? "" : ";") + comments.slice(start, end);
      if (rule && !allowed.test(comment)) {
        const first = start + part.search(/\S/);
        found.push({
          line: sql.slice(0, piece.start + first).split(/\r\n|\r|\n/).length,
          statement: piece.text.slice(first, end).trim().replace(/\s+/g, " "),
          reason: rule.reason,
        });
      }
      start = end + 1;
    }
  }
  return found;
}
