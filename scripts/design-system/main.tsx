import "./styles.css";
import { MotionConfig } from "motion/react";
import { createRoot } from "react-dom/client";
import { PREVIEW_PATH } from "./shared/protocol";

const root = createRoot(document.getElementById("root") as HTMLElement);

if (location.pathname === PREVIEW_PATH) {
	// 必须先初始化动效变速时钟，再加载预览组件，确保所有动画使用变速后的时钟
	await import("./preview/playback");
	const { Preview } = await import("./preview/entry");
	root.render(
		<MotionConfig reducedMotion="user">
			<Preview />
		</MotionConfig>,
	);
} else {
	const { App } = await import("./shell/app");
	root.render(
		<MotionConfig reducedMotion="user">
			<App />
		</MotionConfig>,
	);
}
