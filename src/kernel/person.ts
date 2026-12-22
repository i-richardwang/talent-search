import type { PersonRole } from "./person-status";

/** 人员卡片视图的一行；与数据库视图同形，由测试对齐。 */
export type PersonCard = {
	personId: string;
	empId: string | null;
	touchIntent: string;
	lastTouchedAt: string | null;
	nextFollowUpAt: string | null;
	ownerId: string | null;
	ownerName: string;
	ownerProtected: boolean;
	talentType: string;
	recentCompany: string;
	recentTitle: string;
	name: string;
	educationLevel: string;
	educationRank: number | null;
	school: string;
	major: string;
	graduationYear: number | null;
	schoolTier: string;
	overseasEducated: boolean | null;
	curDept: string;
	curDeptPath: string;
	curTitle: string;
	curSeqL1: string;
	curSeqL2: string;
	curSeqL3: string;
	curLevel: string;
	curLevelBand: string;
	curLevelRank: number | null;
	hireDate: string | null;
	recruitment: string;
};

export type PersonRow = PersonRole &
	Pick<
		PersonCard,
		| "personId"
		| "name"
		| "empId"
		| "curSeqL1"
		| "curSeqL2"
		| "touchIntent"
		| "nextFollowUpAt"
	>;
