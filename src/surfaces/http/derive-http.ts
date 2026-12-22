import "@tanstack/react-start/server-only";
import { deriveMode, deriveToken } from "#/capabilities/corpus/derive-standard";
import {
	claimDeriveBatch,
	DERIVE_BODY_BYTES,
	deriveClaim,
	deriveEnvelope,
	submitDeriveBatch,
} from "#/capabilities/corpus/work-queue";
import { readBody } from "#/platform/http/request-body";
import { scheduleAfterResults } from "#/platform/jobs/queue";
import { rejectCorpusCaller, sealed } from "./corpus-gate";

export function rejectDerive(request: Request) {
	return rejectCorpusCaller(
		request,
		deriveMode() === "external" ? deriveToken() : undefined,
	);
}

export async function readDeriveInputs(request: Request) {
	const denied = rejectDerive(request);
	if (denied) return denied;
	const params = deriveClaim.safeParse(
		Object.fromEntries(new URL(request.url).searchParams),
	);
	if (!params.success)
		return sealed({ error: "请检查 kind、limit、part 和 parts" }, 400);
	return sealed(await claimDeriveBatch(params.data));
}

export async function receiveDeriveResults(
	request: Request,
	onAccepted: () => Promise<unknown> = () => scheduleAfterResults("derive"),
) {
	const denied = rejectDerive(request);
	if (denied) return denied;
	const raw = await readBody(request, DERIVE_BODY_BYTES);
	if (raw === null) return sealed({ error: "提交内容超过 512 KiB" }, 413);
	let input: unknown;
	try {
		input = JSON.parse(raw);
	} catch {
		return sealed({ error: "需要 JSON 格式" }, 400);
	}
	const batch = deriveEnvelope.safeParse(input);
	if (!batch.success)
		return sealed({ error: "需要 kind、standard 和 1 至 100 条 results" }, 400);
	return sealed(await submitDeriveBatch(batch.data, { onAccepted }));
}
