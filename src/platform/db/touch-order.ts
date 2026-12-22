/** 有效联系日：填了联系日期就用它，没填就是登记那天；t 指 person_touch。 */
export const TOUCH_DAY = "coalesce(t.touched_at, t.recorded_day)";
export const TOUCH_ORDER = `${TOUCH_DAY} desc,t.created_at desc,t.id desc`;
