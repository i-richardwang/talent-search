"use client";

import { CopyButton } from "#/components/ui/copy-button";
import { Tag } from "#/components/ui/tag";

export function CodeBlock({
	children,
	language,
}: {
	children: string;
	language: string;
}) {
	const text = children.trim();
	return (
		<div className="ui-code-block">
			<div className="ui-code-block-actions">
				<CopyButton
					className="ui-code-block-copy"
					content={text}
					size="header"
				/>
			</div>
			<Tag className="ui-code-block-language">{language}</Tag>
			<div className="ui-code-block-body">
				<pre className="ui-code-block-pre">
					<code className="ui-code-block-code">
						{text.split("\n").map((line, index) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: 行没有别的身份，第几行就是它的键
							<span className="ui-code-block-line" key={index}>
								{line}
							</span>
						))}
					</code>
				</pre>
			</div>
		</div>
	);
}
