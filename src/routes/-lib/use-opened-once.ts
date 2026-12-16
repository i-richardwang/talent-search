import { useState } from "react";

/** 首次打开后保持挂载，既延迟加载重弹窗代码，又保留关闭动画与弹层状态。 */
export function useOpenedOnce(open: boolean): boolean {
	const [opened, setOpened] = useState(open);
	if (open && !opened) setOpened(true);
	return opened;
}
