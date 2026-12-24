import type { Plugin } from "vite";

// Code that holds secrets or talks to the database
const SERVER_ONLY = /\/src\/(server\/|emails\/|env\.ts|load-env\.ts)/;

/**
 * Stops the build when the browser would receive server code, also through another
 * file. `import type` is fine, because it is gone by then. Oxlint already flags the
 * direct imports in the editor, see `.oxlintrc.json`.
 */
export function importBoundaries(): Plugin {
  return {
    name: "acme:import-boundaries",
    enforce: "pre",
    applyToEnvironment: ({ name }) => name === "client",
    async resolveId(source, importer, options) {
      if (!importer) return null;
      const resolved = await this.resolve(source, importer, {
        ...options,
        skipSelf: true,
      });
      if (resolved && SERVER_ONLY.test(resolved.id)) {
        this.error(
          `Browser code can't import server code: ${importer} imports "${source}". ` +
            "Call the API, move the shared part to src/shared, or use `import type`.",
        );
      }
      return resolved;
    },
  };
}
