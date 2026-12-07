/** 重新生成 `public/` 下的图标与应用清单；标志图形或主色、画布配色改动后运行并提交产物。 */
import { mkdirSync, writeFileSync } from "node:fs";
import { drawIcons } from "./draw";

const PUBLIC = new URL("../../public/", import.meta.url);

mkdirSync(PUBLIC, { recursive: true });
for (const [name, data] of Object.entries(drawIcons())) {
	writeFileSync(new URL(name, PUBLIC), data);
	console.log(`public/${name}`);
}
