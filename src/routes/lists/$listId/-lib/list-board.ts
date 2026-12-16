import type { loadListBoard } from "#/surfaces/rpc/list-functions";

export type ListBoard = NonNullable<Awaited<ReturnType<typeof loadListBoard>>>;
export type ListMember = ListBoard["table"]["rows"][number];
