/** 有高低之分的人员条件：档名所属的档位流，以及人员目录里存档高的列。 */
export const ORDINAL_STREAM = {
	level: "level",
	education: "education",
} as const;

export type OrdinalStream =
	(typeof ORDINAL_STREAM)[keyof typeof ORDINAL_STREAM];

export const ORDINAL_RANK_COLUMN = {
	level: "level_rank",
	education: "education_rank",
} as const satisfies Record<keyof typeof ORDINAL_STREAM, string>;
