/**
 * 按 `src/components/logo.tsx` 的图形与 `src/styles.css` 的配色画出浏览器、主屏与安装图标：
 *
 *   icon.svg              标签页图标，随系统深浅色切换
 *   favicon.ico           32px，给不认 SVG 图标的浏览器（Safari 26 之前）和只请求这个地址的工具
 *   apple-touch-icon.png  180px 铺满底色，iOS 添加到主屏幕时用，圆角由系统裁
 *   icon-192.png、icon-512.png  安装为应用时用，圆角底板、四角透明
 *   icon-mask.png         512px 铺满底色，图形缩进安卓启动器裁切后保留的中心圆
 *   manifest.webmanifest  应用清单
 *
 * 底板取主色令牌、图形取画布令牌，与主按钮的配色一致。
 */
import { readFileSync } from "node:fs";
import { Resvg } from "@resvg/resvg-js";
import { LOGO } from "#/components/logo";
import { readSource, THEME_SOURCE } from "../design-system/shared/tokens/css";

export const PRODUCT_NAME = "人才搜索";

/** 镜柄末端离中心最远，约为边长的 51%；缩到 0.75 后约 38%，落在启动器保留的 40% 半径以内。 */
const MASKABLE_SCALE = 0.75;

const theme = readSource([
	readFileSync(new URL(`../../${THEME_SOURCE}`, import.meta.url), "utf8"),
]);

function color(name: string) {
	const key = `--color-${name}`;
	const light = theme.light[key];
	const dark = theme.dark[key];
	if (!light?.startsWith("#") || !dark?.startsWith("#"))
		throw new Error(`${THEME_SOURCE} 里 ${key} 的浅色、深色值要写成 hex`);
	return { dark, light };
}

const tile = color("primary");
const ink = color("canvas");

/** 颜色写成 CSS 值，标签页图标可以用自定义属性随深浅色切换。 */
function draw({
	tile,
	ink,
	rounded = true,
	scale = 1,
	head = "",
}: {
	tile: string;
	ink: string;
	rounded?: boolean;
	scale?: number;
	head?: string;
}) {
	const { size, radius } = LOGO;
	const offset = (size / 2) * (1 - scale);
	const place =
		scale === 1
			? ""
			: ` transform="translate(${offset} ${offset}) scale(${scale})"`;
	return [
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}">`,
		head,
		`<rect width="${size}" height="${size}"${rounded ? ` rx="${radius}"` : ""} style="fill:${tile}"/>`,
		`<g${place}>`,
		`<path d="${LOGO.figure}" style="fill:${ink}"/>`,
		`<g fill="none" stroke-linecap="round" style="stroke:${ink}">`,
		`<path d="${LOGO.lens.d}" stroke-width="${LOGO.lens.width}"/>`,
		`<path d="${LOGO.handle.d}" stroke-width="${LOGO.handle.width}"/>`,
		"</g></g></svg>\n",
	].join("");
}

function png(size: number, options: { rounded?: boolean; scale?: number }) {
	const source = draw({ ink: ink.light, tile: tile.light, ...options });
	return new Resvg(source, {
		fitTo: { mode: "width", value: size },
		font: { loadSystemFonts: false },
	})
		.render()
		.asPng();
}

/** 只装一张 PNG 的 .ico，仍在请求 .ico 的浏览器都读得懂。 */
function ico(image: Uint8Array, size: number) {
	const header = Buffer.alloc(22);
	header.writeUInt16LE(1, 2); // 类型：图标
	header.writeUInt16LE(1, 4); // 一张图
	header.writeUInt8(size, 6);
	header.writeUInt8(size, 7);
	header.writeUInt16LE(1, 10); // 色彩平面
	header.writeUInt16LE(32, 12); // 每像素位数
	header.writeUInt32LE(image.length, 14);
	header.writeUInt32LE(header.length, 18);
	return Buffer.concat([header, image]);
}

/** 文本产物：标志图形和两套配色都在 icon.svg 里，测试据此发现改了来源却没重新生成。 */
export function drawText(): Record<string, string> {
	return {
		"icon.svg": draw({
			head: `<title>${PRODUCT_NAME}</title><style>:root{--tile:${tile.light};--ink:${ink.light}}@media (prefers-color-scheme:dark){:root{--tile:${tile.dark};--ink:${ink.dark}}}</style>`,
			ink: "var(--ink)",
			tile: "var(--tile)",
		}),
		"manifest.webmanifest": `${JSON.stringify(
			{
				id: "/",
				name: PRODUCT_NAME,
				short_name: PRODUCT_NAME,
				start_url: "/",
				display: "standalone",
				background_color: ink.light,
				icons: [
					{ src: "/icon-192.png", type: "image/png", sizes: "192x192" },
					{ src: "/icon-512.png", type: "image/png", sizes: "512x512" },
					{
						src: "/icon-mask.png",
						type: "image/png",
						sizes: "512x512",
						purpose: "maskable",
					},
				],
			},
			null,
			"\t",
		)}\n`,
	};
}

export function drawIcons(): Record<string, string | Uint8Array> {
	return {
		...drawText(),
		"favicon.ico": ico(png(32, {}), 32),
		"apple-touch-icon.png": png(180, { rounded: false }),
		"icon-192.png": png(192, {}),
		"icon-512.png": png(512, {}),
		"icon-mask.png": png(512, { rounded: false, scale: MASKABLE_SCALE }),
	};
}
