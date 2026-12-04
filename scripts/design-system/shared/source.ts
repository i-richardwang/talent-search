import { sources } from "./source-files";
import { readSource } from "./tokens/css";
import { draftModel } from "./tokens/draft";

export const baseline = readSource(Object.values(sources));

export const { originalValue, pruneDraft, tokenValue, updateToken } =
	draftModel(baseline);
