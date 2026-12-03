import type { loadListBoard } from "#/server/list-functions";

export type ListBoard = NonNullable<Awaited<ReturnType<typeof loadListBoard>>>;
export type ListMember = ListBoard["table"]["rows"][number];
