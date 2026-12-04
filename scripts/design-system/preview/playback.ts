// motion 逐帧动画依赖 performance.now() 与 rAF 时间戳，须在组件加载前注入缩放时钟；CSS/WAAPI 通过 playbackRate 同步调速。

let rate = 1;
const realNow = performance.now.bind(performance);
const realFrame = window.requestAnimationFrame.bind(window);
let realBase = realNow();
let virtualBase = realBase;

const virtualNow = () => virtualBase + (realNow() - realBase) * rate;

performance.now = virtualNow;
window.requestAnimationFrame = (callback) =>
	realFrame(() => callback(virtualNow()));

let watching = false;

function watch() {
	for (const animation of document.getAnimations()) {
		if (animation.playbackRate !== rate) animation.playbackRate = rate;
	}
	if (rate === 1) {
		watching = false;
		return;
	}
	realFrame(watch);
}

export function setPlaybackRate(next: number) {
	virtualBase = virtualNow();
	realBase = realNow();
	rate = next;
	if (!watching) {
		watching = true;
		realFrame(watch);
	}
}
