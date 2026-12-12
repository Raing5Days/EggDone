import { computed, Image, signal, Text, View } from "nsh";
import { Input, Popover } from "nsh/base";
import type { Todo } from "../src/lib/types";
import clock from "./clock.svg";

const pad = (n: number) => String(n).padStart(2, "0");
const day = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const local = (d: Date) => `${day(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const ink = "#392F21", muted = "#796F60", gold = "#FFCA42";
const row = { flexDirection: "row", alignItems: "center" } as const;
const button = { alignItems: "center", justifyContent: "center", height: 28, borderRadius: 8, cursor: "pointer" } as const;
const hover = { backgroundColor: "#FFEDBD" };
const weekdays = ["一", "二", "三", "四", "五", "六", "日"];

export function dueLabel(todo: Todo) {
  return todo.due_at == null ? todo.due_date ?? "" : local(new Date(todo.due_at)).replace("T", " ");
}

export function DuePicker(props: { todo: () => Todo; save: (value: number | null) => boolean }) {
  const open = signal(false);
  const selected = signal("");
  const today = signal("");
  const month = signal(new Date());
  const hour = signal("");
  const minute = signal("");
  const error = signal("");
  const cells = computed(() => {
    const y = month().getFullYear(), m = month().getMonth();
    const first = (new Date(y, m, 1).getDay() + 6) % 7;
    // Keep calendar arithmetic independent of DST transitions.
    return Array.from({ length: 42 }, (_, i) => new Date(y, m, 1 - first + i, 12));
  });

  function select(date: Date) {
    selected.set(day(date));
    month.set(new Date(date.getFullYear(), date.getMonth(), 1));
    error.set("");
  }
  function quick(offset: number) {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    select(date);
  }
  function changeMonth(delta: number) {
    month.set(new Date(month().getFullYear(), month().getMonth() + delta, 1));
  }
  function toggle(show: boolean) {
    if (show) {
      const todo = props.todo();
      const date = todo.due_at != null ? new Date(todo.due_at) : todo.due_date ? new Date(`${todo.due_date}T18:00`) : new Date(Date.now() + 3600000);
      today.set(day(new Date()));
      select(date);
      hour.set(pad(date.getHours()));
      minute.set(pad(date.getMinutes()));
    }
    open.set(show);
  }
  function submit(clear = false) {
    if (clear) {
      if (props.save(null)) open.set(false);
      return;
    }
    if (!/^\d{1,2}$/.test(hour()) || !/^\d{1,2}$/.test(minute()) || +hour() > 23 || +minute() > 59) {
      error.set("时 0–23，分 0–59");
      return;
    }
    const value = `${selected()}T${pad(+hour())}:${pad(+minute())}`;
    const date = new Date(value);
    if (local(date) !== value || date.getTime() < 0) return error.set("本地时间无效");
    if (props.save(date.getTime())) open.set(false);
  }
  function timeField(id: string, label: string, field: typeof hour) {
    return <Input testID={`due-${id}`} accessibilityLabel={label} value={field()} selectTextOnFocus
      style={{ width: 40, height: 28, textAlign: "center", fontSize: 14, color: ink, backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: "#EADCC1", borderRadius: 7 }}
      onChange={e => { field.set(e.value); error.set(""); }} onSubmit={() => submit()} />;
  }
  function cell(index: number) {
    const date = () => cells()[index];
    const active = () => day(date()) === selected();
    const current = () => day(date()) === today();
    return (
      <View role="button" testID={`due-day-${day(date())}`} accessibilityLabel={day(date())}
        onPress={() => select(date())} hoverStyle={hover}
        style={{ ...button, width: 36, height: 24, borderWidth: 1, borderColor: current() ? "#E9AB21" : "transparent",
          backgroundColor: active() ? gold : "transparent" }}>
        <Text style={{ fontSize: 12, fontWeight: active() || current() ? 700 : 400,
          color: date().getMonth() === month().getMonth() ? ink : "#B6AE9F" }}>{date().getDate()}</Text>
      </View>
    );
  }
  return (
    <Popover open={open()} onOpenChange={e => toggle(e.open)} align="end" offset={4} margin={6}
      popupStyle={{ width: 274, padding: 10, borderWidth: 1, borderColor: "#E9DCC3", backgroundColor: "#FFFCF2F5", backdropFilter: "blur(14px)", borderRadius: 14, boxShadow: "0 6px 18px #50360624" }}
      trigger={<View testID={`due-${props.todo().id}`} role="button" accessibilityLabel="设置预计完成时间"
        style={{ ...button, width: 29, backgroundColor: dueLabel(props.todo()) ? "#FFF0C2" : "transparent" }} hoverStyle={hover}>
        <Image src={clock} style={{ width: 17, height: 17, tintColor: dueLabel(props.todo()) ? "#986000" : muted }} />
      </View>}>
      <View style={{ ...row, justifyContent: "space-between" }}>
        <View role="button" testID="due-prev" accessibilityLabel="上个月" style={{ ...button, width: 32 }} hoverStyle={hover} onPress={() => changeMonth(-1)}><Text style={{ fontSize: 19, color: ink }}>‹</Text></View>
        <Text style={{ fontWeight: 700, color: ink, fontSize: 14 }}>{`${month().getFullYear()}年${month().getMonth() + 1}月`}</Text>
        <View role="button" testID="due-next" accessibilityLabel="下个月" style={{ ...button, width: 32 }} hoverStyle={hover} onPress={() => changeMonth(1)}><Text style={{ fontSize: 19, color: ink }}>›</Text></View>
      </View>
      <View style={{ ...row, height: 22 }}>
        {weekdays.map(label => <Text style={{ width: 36, textAlign: "center", fontSize: 11, color: muted }}>{label}</Text>)}
      </View>
      {[0, 1, 2, 3, 4, 5].map(week => <View style={row}>{weekdays.map((_, i) => cell(week * 7 + i))}</View>)}
      <View style={{ ...row, height: 39, gap: 5, marginTop: 4, borderTopWidth: 1, borderColor: "#EDE5D6" }}>
        <Text style={{ flex: 1, fontSize: 12, color: error() ? "#A55641" : muted }}>{error() || `预计完成  ${selected().slice(5).replace("-", "/")}`}</Text>
        {timeField("hour", "小时", hour)}<Text style={{ color: ink }}>:</Text>{timeField("minute", "分钟", minute)}
      </View>
      <View style={{ ...row, gap: 4 }}>
        <View role="button" testID="due-today" style={{ ...button, width: 46 }} hoverStyle={hover} onPress={() => quick(0)}><Text style={{ color: ink, fontSize: 13 }}>今天</Text></View>
        <View role="button" testID="due-tomorrow" style={{ ...button, width: 46 }} hoverStyle={hover} onPress={() => quick(1)}><Text style={{ color: ink, fontSize: 13 }}>明天</Text></View>
        <View style={{ flex: 1 }} />
        {!!dueLabel(props.todo()) && !props.todo().repeat_rule && <View role="button" testID="due-clear" style={{ ...button, width: 44 }} hoverStyle={hover} onPress={() => submit(true)}><Text style={{ color: "#A55641", fontSize: 13 }}>清除</Text></View>}
        <View role="button" testID="due-save" style={{ ...button, width: 58, backgroundColor: gold }} onPress={() => submit()}><Text style={{ color: ink, fontWeight: 700, fontSize: 13 }}>保存</Text></View>
      </View>
    </Popover>
  );
}
