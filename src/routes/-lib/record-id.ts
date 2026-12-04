import { notFound } from "@tanstack/react-router";
import { z } from "zod";

export function recordIdParam(value: string) {
	const id = z.int32().positive().safeParse(Number(value));
	if (!id.success) throw notFound();
	return id.data;
}
