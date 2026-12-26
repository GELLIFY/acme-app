const breakpoint = "\n--> statement-breakpoint\n";

/**
 * The last changes to a migration that AWS's tool already converted.
 *
 * Foreign keys are added without checking the rows already there, so a check follows them.
 *
 * `repeatable` is for previews, where a new push stops the running deploy. That can leave a table
 * or an index made but not recorded, and making it again would fail. Production is never stopped,
 * and there a leftover should be seen.
 */
export function finishForDsql(
  sql: string,
  { repeatable }: { repeatable: boolean },
) {
  const checks = [
    ...sql.matchAll(
      /ALTER TABLE ("[^"]+") ADD CONSTRAINT ("[^"]+") FOREIGN KEY[^;]* NOT VALID;/g,
    ),
  ].map(
    ([, table, constraint]) =>
      `ALTER TABLE ASYNC ${table} VALIDATE CONSTRAINT ${constraint};`,
  );
  const result = [sql.trimEnd(), ...checks].join(breakpoint);
  if (!repeatable) return result;
  return result
    .replace(/^(\s*CREATE TABLE )(?!IF NOT EXISTS)/gim, "$1IF NOT EXISTS ")
    .replace(
      /^(\s*CREATE (?:UNIQUE )?INDEX ASYNC )(?!IF NOT EXISTS)/gim,
      "$1IF NOT EXISTS ",
    )
    .replace(/( ADD COLUMN )(?!IF NOT EXISTS)/gi, "$1IF NOT EXISTS ");
}
