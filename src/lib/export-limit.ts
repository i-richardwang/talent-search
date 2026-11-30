import { RESULT_MAX } from "#/search/weights";
/** 跨多组筛选勾选时，一次操作允许的人员数。 */
export const EXPORT_MAX = RESULT_MAX * 10;
export const EXPORT_LIMIT_HINT = `单次最多导出 ${EXPORT_MAX} 人，请缩小筛选范围`;
