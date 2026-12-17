import "@tanstack/react-start/server-only";
import { taskRunner } from "#/capabilities/corpus/tasks";
import { solveCorpusQueue } from "./solver";

/** 语料任务接上内置处理器：解析与词表整理在内置模式下由它领题作答，外部模式下它领不到题。 */
export const runTask = taskRunner(solveCorpusQueue);
