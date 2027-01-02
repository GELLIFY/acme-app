const breakpoint = "\n--> statement-breakpoint\n";

/**
 * The last changes to a migration that AWS's tool already converted.
 *
 * Foreign keys are added without checking the rows already there, so a check follows them.
 *
 * It also lets a migration run again: a new push stops the running deploy, which can leave a table or
 * an index made but not recorded, and making it again would fail.
 */
export function finishForDsql(sql: string) {
  const checks = [
    ...sql.matchAll(
      /ALTER TABLE ("[^"]+") ADD CONSTRAINT ("[^"]+") FOREIGN KEY[^;]* NOT VALID;/g,
    ),
  ].map(
    ([, table, constraint]) =>
      `ALTER TABLE ASYNC ${table} VALIDATE CONSTRAINT ${constraint};`,
  );
  return [sql.trimEnd(), ...checks]
    .join(breakpoint)
    .replace(/^(\s*CREATE TABLE )(?!IF NOT EXISTS)/gim, "$1IF NOT EXISTS ")
    .replace(
      /^(\s*CREATE (?:UNIQUE )?INDEX ASYNC )(?!IF NOT EXISTS)/gim,
      "$1IF NOT EXISTS ",
    )
    .replace(/( ADD COLUMN )(?!IF NOT EXISTS)/gi, "$1IF NOT EXISTS ");
}
