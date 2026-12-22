/** 逐条读出 SSE 事件；带 id 行的把它当 seq 一起交出，注释行（保活）跳过。 */
export async function readEvents<T>(
	body: NonNullable<Response["body"]>,
	onEvent: (event: T, seq: number | null) => void,
) {
	const reader = body.pipeThrough(new TextDecoderStream()).getReader();
	try {
		let buffer = "";
		for (;;) {
			const { done, value } = await reader.read();
			if (done) return;
			buffer += value;
			for (let end = buffer.indexOf("\n\n"); end !== -1; ) {
				const lines = buffer.slice(0, end).split("\n");
				buffer = buffer.slice(end + 2);
				const data = lines
					.filter((line) => line.startsWith("data: "))
					.map((line) => line.slice("data: ".length))
					.join("\n");
				const id = lines.find((line) => line.startsWith("id: "));
				const seq = id ? Number(id.slice("id: ".length)) : Number.NaN;
				if (data)
					onEvent(JSON.parse(data) as T, Number.isFinite(seq) ? seq : null);
				end = buffer.indexOf("\n\n");
			}
		}
	} finally {
		await reader.cancel().catch(() => {});
	}
}
