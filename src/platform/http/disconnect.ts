import "@tanstack/react-start/server-only";

/**
 * 浏览器中途离开时，框架按断连原因抛错，再在最外层当成故障整段打进日志。
 * 在那之前收住：没有人接的响应用 499 结束；其余错误照常抛出，由框架记下并回 500。
 */
export function quietOnDisconnect<Rest extends unknown[]>(
	handle: (request: Request, ...rest: Rest) => Response | Promise<Response>,
) {
	return async (request: Request, ...rest: Rest): Promise<Response> => {
		try {
			return await handle(request, ...rest);
		} catch (error) {
			if (request.signal.aborted && error === request.signal.reason)
				return new Response(null, { status: 499 });
			throw error;
		}
	};
}
