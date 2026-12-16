/** 只含文字或单像素图片的合成 PDF，供简历上传链路测试。 */
export function pdf(text: string | string[], imageOnly = false) {
	const pages = typeof text === "string" ? [text] : text;
	const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
	const objects = [
		"<< /Type /Catalog /Pages 2 0 R >>",
		`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`,
		"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
		...pages.flatMap((value, i) => {
			const stream = imageOnly
				? "q 200 0 0 200 50 50 cm BI /W 1 /H 1 /CS /RGB /BPC 8 /F /AHx ID ff0000> EI Q"
				: `BT /F1 12 Tf 72 720 Td (${value}) Tj ET`;
			return [
				`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
				`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
			];
		}),
	];
	let buffer = "%PDF-1.4\n";
	const offsets = [0];
	for (const [i, o] of objects.entries()) {
		offsets.push(buffer.length);
		buffer += `${i + 1} 0 obj\n${o}\nendobj\n`;
	}
	const xref = buffer.length;
	buffer += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
		.slice(1)
		.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`)
		.join(
			"",
		)}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	return new TextEncoder().encode(buffer);
}
