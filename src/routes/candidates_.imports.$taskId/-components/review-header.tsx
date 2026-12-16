import { Link } from "@tanstack/react-router";
import {
	ChevronLeftIcon,
	ChevronRightIcon,
	ExternalLinkIcon,
} from "lucide-react";
import { ActionIcon } from "#/components/ui/action-icon";
import { Breadcrumb } from "#/components/ui/breadcrumb";
import { Divider } from "#/components/ui/divider";
import { PageHeader } from "#/routes/-components/page-header";
import { candidateSearch } from "#/routes/-lib/candidate-search";

type QueueItem = { id: string; filename: string };

export function ReviewHeader({
	filename,
	pdfUrl,
	queue,
	taskId,
	busy,
	onNavigateQueue,
}: {
	filename?: string;
	pdfUrl?: string;
	queue?: readonly QueueItem[];
	taskId?: string;
	busy?: boolean;
	onNavigateQueue?: (taskId: string) => void;
}) {
	const index = queue?.findIndex((item) => item.id === taskId) ?? -1;
	const prev = index > 0 ? queue?.[index - 1] : undefined;
	const next = index >= 0 ? queue?.[index + 1] : undefined;
	return (
		<PageHeader
			leadingAction={
				<Breadcrumb
					items={[
						{
							key: "candidates",
							label: "外部人才库",
							render: (
								<Link
									search={candidateSearch({ tab: "imports" })}
									to="/candidates"
								/>
							),
						},
						{ key: "file", label: filename ?? "确认简历" },
					]}
				/>
			}
			right={
				<div className="flex items-center gap-2">
					{queue && queue.length > 1 && onNavigateQueue && (
						<>
							<div className="flex items-center gap-1">
								<ActionIcon
									disabled={!prev || busy}
									icon={ChevronLeftIcon}
									onClick={() => prev && onNavigateQueue(prev.id)}
									size="header"
									title={prev ? `上一份：${prev.filename}` : "上一份待确认"}
								/>
								<ActionIcon
									disabled={!next || busy}
									icon={ChevronRightIcon}
									onClick={() => next && onNavigateQueue(next.id)}
									size="header"
									title={next ? `下一份：${next.filename}` : "下一份待确认"}
								/>
							</div>
							<Divider orientation="vertical" />
						</>
					)}
					{pdfUrl && (
						<ActionIcon
							aria-label="在新标签页打开原件"
							icon={ExternalLinkIcon}
							render={<a href={pdfUrl} rel="noreferrer" target="_blank" />}
							size="header"
							title="在新标签页打开原件"
						/>
					)}
				</div>
			}
			title={null}
		/>
	);
}
