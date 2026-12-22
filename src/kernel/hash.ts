function fnv(text: string, seed: number): string {
	let h = seed;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return h.toString(16).padStart(8, "0");
}

/** 短而稳定的内容标识，不用于安全用途。 */
export function hashOf(text: string): string {
	return fnv(text, 0x811c9dc5) + fnv(text, 0x01234567);
}
