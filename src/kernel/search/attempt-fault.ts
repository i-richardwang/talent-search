/** 模型端点没答上来的三种情况：连不上、一直等不到回应，或者被拒绝。 */
export type EndpointFault = "unreachable" | "timeout" | "rejected";

/** 一次 AI 搜索没有完成的原因；搜索页与AI 助手按同一份说法告诉用户。 */
export type AttemptFault =
	| "unconfigured"
	| EndpointFault
	| "unanswered"
	| "broken"
	| "stopped";

export const FAULT_COPY: Record<
	AttemptFault,
	{
		title: string;
		hint: string;
		retry: boolean;
		keyword: boolean;
	}
> = {
	unconfigured: {
		title: "AI 搜索还没开通",
		hint: "可以先用关键词搜索。",
		retry: false,
		keyword: true,
	},
	unreachable: {
		title: "AI 服务暂时连不上",
		hint: "这句需求已经记下，稍后点重试就行；着急的话可以先用关键词搜索。",
		retry: true,
		keyword: true,
	},
	timeout: {
		title: "AI 响应超时",
		hint: "这句需求已经记下，稍后点重试就行；着急的话可以先用关键词搜索。",
		retry: true,
		keyword: true,
	},
	rejected: {
		title: "AI 服务出了问题",
		hint: "这句需求已经记下，稍后点重试就行；一直不行请联系管理员。",
		retry: true,
		keyword: true,
	},
	unanswered: {
		title: "没能理解这段需求",
		hint: "重试一次，或者换个说法再说一遍。",
		retry: true,
		keyword: false,
	},
	broken: {
		title: "这次没有完成",
		hint: "多半是网络或服务器的临时问题，重试一下；一直不行请联系管理员。",
		retry: true,
		keyword: false,
	},
	stopped: {
		title: "这次搜索已停止",
		hint: "这句需求已经记下，需要时点重试接着找。",
		retry: true,
		keyword: false,
	},
};

export const FAULT_EXIT_LABEL = {
	retry: "重试",
	keyword: "改用关键词搜索",
} as const;

type FaultExit = keyof typeof FAULT_EXIT_LABEL;

export function faultExits(fault: AttemptFault): FaultExit[] {
	const copy = FAULT_COPY[fault];
	return (["retry", "keyword"] as const).filter((exit) => copy[exit]);
}
