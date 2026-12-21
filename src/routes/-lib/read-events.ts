export async function readEvents<T>(
	body: NonNullable<Response["body"]>,
	onEvent: (event: T) => void,
) {
	const reader = body.pipeThrough(new TextDecoderStream()).getReader();
	try {
		let buffer = "";
		for (;;) {
			const { done, value } = await reader.read();
			if (done) return;
			buffer += value;
			for (let end = buffer.indexOf("\n\n"); end !== -1; ) {
				const data = buffer
					.slice(0, end)
					.split("\n")
					.filter((line) => line.startsWith("data: "))
					.map((line) => line.slice("data: ".length))
					.join("\n");
				buffer = buffer.slice(end + 2);
				if (data) onEvent(JSON.parse(data) as T);
				end = buffer.indexOf("\n\n");
			}
		}
	} finally {
		await reader.cancel().catch(() => {});
	}
}
