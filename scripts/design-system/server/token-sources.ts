import { globSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type Sources, TOKEN_SOURCE_PATTERNS } from "../shared/tokens/css";

export const REPO_ROOT = resolve(import.meta.dirname, "../../..");

export function readTokenSources(): Sources {
	return Object.fromEntries(
		globSync([...TOKEN_SOURCE_PATTERNS], { cwd: REPO_ROOT })
			.sort()
			.map((file) => [file, readFileSync(join(REPO_ROOT, file), "utf8")]),
	);
}
