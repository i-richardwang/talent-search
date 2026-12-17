import { useElementWidth } from "#/components/ui/app-layout";
export function useWorkspaceSize() {
	const { ref, width } = useElementWidth();
	return { ref, width, wide: width === null || width >= 860 };
}
