import { type ReactNode, useId, useState } from "react";
import { Tag } from "./tag";

interface QuestionOption {
	key: string;
	label: string;
	description?: string;
	current?: boolean;
}

export function Question({
	question,
	options,
	onChoose,
}: {
	question: string;
	options: readonly QuestionOption[];
	onChoose: (key: string) => unknown;
}): ReactNode {
	const id = useId();
	const [choosing, setChoosing] = useState(false);
	const choose = async (key: string) => {
		setChoosing(true);
		try {
			await onChoose(key);
		} finally {
			setChoosing(false);
		}
	};
	return (
		<div className="ui-question">
			<p id={id}>{question}</p>
			<fieldset aria-labelledby={id} className="ui-question-options">
				{options.map((option, i) => {
					const body = (
						<>
							<span className="ui-question-index">{i + 1}</span>
							<span className="ui-question-body">
								<span className="ui-question-label">
									{option.label}
									{option.current && (
										<Tag size="small" variant="outlined">
											当前
										</Tag>
									)}
								</span>
								{option.description && (
									<span className="ui-question-description">
										{option.description}
									</span>
								)}
							</span>
						</>
					);
					return option.current ? (
						<div
							aria-current="true"
							className="ui-question-option"
							data-current=""
							key={option.key}
						>
							{body}
						</div>
					) : (
						<button
							className="ui-question-option"
							disabled={choosing}
							key={option.key}
							onClick={() => void choose(option.key)}
							type="button"
						>
							{body}
						</button>
					);
				})}
			</fieldset>
		</div>
	);
}

export function AnsweredQuestion({
	question,
	answer,
}: {
	question: string;
	answer: string | null;
}): ReactNode {
	return (
		<div className="ui-question-answered">
			<p>{question}</p>
			{answer && <p className="ui-question-answer">{answer}</p>}
		</div>
	);
}
