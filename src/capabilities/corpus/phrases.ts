import "@tanstack/react-start/server-only";
import type { CorpusClient } from "#/platform/db/corpus-session";

export async function prunePhrases(client: CorpusClient): Promise<void> {
	await client.query(
		`delete from phrase p
		 where not exists (
			select 1 from experience_phrase ep where ep.phrase_id = p.id)`,
	);
}

export const phraseContentSql = `(select md5(coalesce(
	jsonb_agg(jsonb_build_array(ep.route, p.text, ep.engagement)
		order by ep.route collate "C", p.text collate "C"), '[]'::jsonb)::text)
	from experience_phrase ep join phrase p on p.id=ep.phrase_id
	where ep.experience_id=e.id)`;
