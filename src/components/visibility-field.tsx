import { useState } from "react";
import type { ProfileRange, ProfileVisibility } from "#/kernel/visibility";
import { loadMyOrganizations } from "#/surfaces/rpc/search-functions";
import { OrgPicker, useOrganizationDirectory } from "./org-picker";
import { Form } from "./ui/form";
import { Radio, RadioGroup } from "./ui/radio";

type RangeDraft = { visibility: ProfileVisibility; orgPath: string };

/** 外部资料可见范围的编辑状态；选了「仅指定组织可见」但还没挑组织时 range 为空。 */
export function useRangeDraft(initial: ProfileRange) {
	const [draft, setDraft] = useState<RangeDraft>({
		visibility: initial.visibility,
		orgPath: initial.orgPath ?? "",
	});
	const range: ProfileRange | null =
		draft.visibility === "public"
			? { visibility: "public", orgPath: null }
			: draft.orgPath
				? { visibility: "org", orgPath: draft.orgPath }
				: null;
	return { draft, setDraft, range };
}

export function VisibilityField({
	draft,
	onChange,
	disabled = false,
}: {
	draft: RangeDraft;
	onChange: (next: RangeDraft) => void;
	disabled?: boolean;
}) {
	const organizations = useOrganizationDirectory(
		() => loadMyOrganizations(),
		draft.visibility === "org",
	);
	return (
		<>
			<Form.Field
				desc="仅指定组织可见时，只有能看这个组织的同事看得到这份简历"
				label="可见范围"
			>
				<RadioGroup
					aria-label="可见范围"
					className="flex flex-wrap gap-x-4 gap-y-2"
					disabled={disabled}
					onChange={(next) => {
						if (next === "org") organizations.request();
						onChange({
							...draft,
							visibility: next === "org" ? "org" : "public",
						});
					}}
					value={draft.visibility}
				>
					<Radio value="public">全公司可见</Radio>
					<Radio value="org">仅指定组织可见</Radio>
				</RadioGroup>
			</Form.Field>
			{draft.visibility === "org" && (
				<Form.Field label="可见组织">
					<OrgPicker
						disabled={disabled}
						{...organizations.picker}
						onChange={(paths) =>
							onChange({ ...draft, orgPath: paths[0] ?? "" })
						}
						single
						value={draft.orgPath ? [draft.orgPath] : []}
					/>
				</Form.Field>
			)}
		</>
	);
}
