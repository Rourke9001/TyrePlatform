import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

export const readEnv = (file) => parseEnv(readFileSync(file, "utf8"));
