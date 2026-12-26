import { readFileSync } from "node:fs";

// What a deploy knows and no secret: the environment's name, address and database, and the
// release. They travel inside each version, so a rollback brings the right ones back.
const file = new URL("./settings.json", import.meta.url);
Object.assign(process.env, JSON.parse(readFileSync(file, "utf8")));
