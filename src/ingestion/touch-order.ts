export const TOUCH_DAY =
	"coalesce(t.touched_at,(t.created_at at time zone 'UTC')::date)";
export const TOUCH_ORDER = `${TOUCH_DAY} desc,t.created_at desc,t.id desc`;
