import { useRef, useState } from "react";
import { emptyTouch } from "#/components/touch-fields";
import {
	educationSummary,
	experienceDates,
	type Resume,
} from "#/ingestion/resume";
import { optionalTouchSchema, type Touch } from "#/ingestion/touch";
import { highestEducation, parseGraduationYear } from "#/lib/education";

export type Profile = Omit<Resume, "experiences">;
export type Job = Resume["experiences"][number];

const blank: Resume = {
	name: "",
	school: "",
	major: "",
	graduationYear: null,
	recruitment: "",
	education: "",
	contacts: { phone: "", email: "", wechat: "" },
	experiences: [],
};

/**
 * 待确认简历的草稿：HR 改过的字段、按原件日期就地校验的结果，以及要提交的那一份简历。
 * 最高学历的学校、专业、学历和毕业年份由页面上那几格编辑，提交时写回最高的那一段教育。
 */
export function useResumeDraft({
	initial,
	initialTouch,
	capturedOn,
}: {
	initial: Resume | null;
	initialTouch: Touch | null;
	capturedOn: string;
}) {
	const [touch, setTouchValue] = useState(initialTouch ?? emptyTouch);
	const [profile, setProfileValue] = useState<Profile>(() => {
		const { experiences: _, ...fields } = initial ?? blank;
		return { ...fields, ...educationSummary(fields, fields.educations) };
	});
	const [gradYearText, setGradYearValue] = useState(() =>
		String(profile.graduationYear ?? ""),
	);
	// 编号按位置起，服务端和浏览器渲染出同一份；新加的一段接着往后编
	const nextJobId = useRef((initial ?? blank).experiences.length);
	const [jobs, setJobs] = useState(() =>
		(initial ?? blank).experiences.map((value, i) => ({
			id: String(i),
			value,
		})),
	);
	const [dirty, setDirty] = useState(false);

	const parsedTouch = optionalTouchSchema.safeParse(touch);
	const year = parseGraduationYear(gradYearText.trim());
	const yearError =
		year === "invalid" ? "请输入 4 位毕业年份（如 2026）" : undefined;
	const graduationYear = year === "invalid" ? null : year;
	const top = highestEducation(profile.educations ?? []);
	const draft: Resume = {
		...profile,
		graduationYear,
		educations: profile.educations?.map((ed) =>
			ed === top
				? {
						...ed,
						school: profile.school,
						major: profile.major ?? "",
						education: profile.education,
						graduationYear,
					}
				: ed,
		),
		experiences: jobs.map((job) => job.value),
	};
	const jobErrors = jobs.map(({ value }) => experienceDates(value, capturedOn));
	const invalid =
		!parsedTouch.success ||
		Boolean(yearError) ||
		jobErrors.some((e) => Boolean(e.start.error || e.end.error)) ||
		!draft.name.trim();

	function edited() {
		if (!dirty) setDirty(true);
	}

	return {
		draft,
		/** 有没有没提交的修改：离开前要问一声。 */
		dirty,
		setDirty,
		invalid,
		profile,
		setProfile(next: Partial<Profile>) {
			edited();
			setProfileValue({ ...profile, ...next });
		},
		gradYearText,
		yearError,
		setGradYearText(text: string) {
			edited();
			setGradYearValue(text);
		},
		/** 最高学历以外的几段教育：最高的那段就是上面那几格。 */
		otherEducations: (profile.educations ?? []).flatMap((ed, index) =>
			ed === top ? [] : [{ ed, index }],
		),
		removeEducation(index: number) {
			edited();
			setProfileValue({
				...profile,
				educations: profile.educations?.filter((_, i) => i !== index),
			});
		},
		jobs: jobs.map((job, i) => ({ ...job, errors: jobErrors[i] })),
		addJob() {
			edited();
			const id = String(nextJobId.current++);
			setJobs((current) => [
				...current,
				{
					id,
					value: {
						type: "work",
						company: "",
						title: "",
						start: "",
						end: "",
						description: "",
					},
				},
			]);
		},
		updateJob<K extends keyof Job>(id: string, key: K, value: Job[K]) {
			edited();
			setJobs((current) =>
				current.map((job) =>
					job.id === id
						? { ...job, value: { ...job.value, [key]: value } }
						: job,
				),
			);
		},
		removeJob(id: string) {
			edited();
			setJobs((current) => current.filter((job) => job.id !== id));
		},
		touch,
		touchError: parsedTouch.error?.issues[0]?.message,
		pendingTouch: parsedTouch.success ? parsedTouch.data : null,
		setTouch(next: Touch) {
			edited();
			setTouchValue(next);
		},
	};
}

export type ResumeDraft = ReturnType<typeof useResumeDraft>;
