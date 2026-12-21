export const MAX_TERM_LEN = 24;

export const MAX_TAG_LEN = 16;

export function tag(value: unknown): string {
	if (typeof value !== "string") return "";
	return value
		.normalize("NFKC")
		.replace(/\s+/g, " ")
		.replace(/^[ ·,，;；]+|[ ·,，;；]+$/g, "");
}

export type TermEntry = {
	canonical: string;
	parent: string | null;
	aliases: string[];
	people: number;
	pending: boolean;
};

export type TermDetail = Omit<TermEntry, "parent"> & {
	excluded: boolean;
	parent: { canonical: string; people: number } | null;
	children: { canonical: string; people: number }[];
};

export type TermTreeItem = {
	canonical: string;
	parent: string | null;
	aliases: string[];
	people: number;
	pending: boolean;
};
