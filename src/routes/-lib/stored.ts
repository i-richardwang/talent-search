import { useCallback, useSyncExternalStore } from "react";

const PREFIX = "talent-search:";

const listeners = new Set<() => void>();
/** 内存镜像：localStorage 不可用时仍可在当前页生效；跨标签页变更时失效以回退读取 localStorage。 */
const memory = new Map<string, string>();

function onStorage(event: StorageEvent) {
	if (event.key === null) memory.clear();
	else if (event.key.startsWith(PREFIX))
		memory.delete(event.key.slice(PREFIX.length));
	for (const listener of listeners) listener();
}

function subscribe(onChange: () => void) {
	if (listeners.size === 0) addEventListener("storage", onStorage);
	listeners.add(onChange);
	return () => {
		listeners.delete(onChange);
		if (listeners.size === 0) removeEventListener("storage", onStorage);
	};
}

function read(key: string): string | null {
	const kept = memory.get(key);
	if (kept !== undefined) return kept;
	try {
		return localStorage.getItem(PREFIX + key);
	} catch {
		return null;
	}
}

function write(key: string, value: string) {
	memory.set(key, value);
	try {
		localStorage.setItem(PREFIX + key, value);
	} catch {}
	for (const listener of listeners) listener();
}

export function useStoredWidth(
	key: string,
	{ fallback, min, max }: { fallback: number; min: number; max: number },
) {
	const raw = useSyncExternalStore(
		subscribe,
		() => read(key),
		() => null,
	);
	const parsed = raw === null ? Number.NaN : Number(raw);
	const width = Number.isFinite(parsed)
		? Math.min(Math.max(parsed, min), max)
		: fallback;
	const setWidth = useCallback(
		(next: number) => write(key, String(Math.round(next))),
		[key],
	);
	return [width, setWidth] as const;
}

export function useStoredId(key: string) {
	const id = useSyncExternalStore(
		subscribe,
		() => read(key) || null,
		() => null,
	);
	const setId = useCallback(
		(value: string | null) => write(key, value ?? ""),
		[key],
	);
	return [id, setId] as const;
}
