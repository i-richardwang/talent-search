export function escapeLike(value: string): string {
	return value.replace(/[\\%_]/g, "\\$&");
}

export function sqlParameters() {
	const values: unknown[] = [];
	return {
		values,
		bind(value: unknown): string {
			return `$${values.push(value)}`;
		},
	};
}
