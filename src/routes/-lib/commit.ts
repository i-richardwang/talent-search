/**
 * **改查询的唯一入口。** 界面上所有「让结果变一批人」的动作——首页敲一句话、
 * 在工作台里补充一句需求、改一个 chip 的强度、停用或删掉一个条件——最后都调用这里：
 * 写入一条查询记录，然后导航到它。改筛选是重新看一遍同一批候选，走 `updateView`。
 *
 * 改查询都 push：记录不可变，浏览器的后退键就是撤销，回到上一条记录。
 */
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import type { QueryInput } from "#/search/spec";
import { commitTurn } from "#/server/functions";
import { useRecents } from "./recents";

/** 写入记录失败时说什么。区分不了原因，也不必区分：能做的只有重试。 */
export const COMMIT_FAILED = "没能提交这次搜索，请重试。";

export function useCommit(currentPools?: string[]) {
	const navigate = useNavigate();
	const { reload } = useRecents();
	// 同一时刻只发一个提交请求：两个请求并发时，先返回的结果会被后返回的覆盖。
	const inFlight = useRef(false);
	const [error, setError] = useState<string | null>(null);

	/**
	 * @param from 人正看着的那一轮：动作作用在它的条件上，新的一轮接在链尾
	 *   （`server/turn.ts` 的 `createTurn`）。首页没有，开一条新链。
	 * 在池内发起或继续搜索时沿用当前池筛选，其余视图筛选从默认值开始。
	 * @returns 成功与否。输入框据此决定要不要清空，失败时留着人刚敲的话好重试。
	 */
	const commit = async (
		input: QueryInput,
		opts: { from?: string; pool?: string } = {},
	) => {
		if (inFlight.current) return false;
		inFlight.current = true;
		setError(null);
		try {
			const { turnId } = await commitTurn({
				data: { from: opts.from, input },
			});
			await navigate({
				to: "/s/$turnId",
				params: { turnId },
				search: { pool: opts.pool ? [opts.pool] : currentPools },
			});
			// 这次任务从这一刻起就在最近搜索里
			void reload();
			return true;
		} catch {
			// 网络断了、服务端或库出错：不说的话转圈停了、什么都没发生
			setError(COMMIT_FAILED);
			return false;
		} finally {
			inFlight.current = false;
		}
	};

	return { error, commit };
}
