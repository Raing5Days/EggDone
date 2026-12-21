import { color } from "./theme";
import { menuState, taskIcon } from "./TaskMenu";
import { computed, Image, signal, Text, View } from "nsh";
import { Input, Popover } from "nsh/base";
import type { RepeatEditScope, RepeatRule, Todo } from "./types";
import { inferReminderChoice, laterTodayReminderAt, localReminderTime, snoozeReminderAt, type ReminderChoice } from "./reminderTimes";
import clock from "./clock.svg";

const pad = (n: number) => String(n).padStart(2, "0");
const day = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const local = (d: Date) => `${day(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const row = { flexDirection: "row", alignItems: "center" } as const;
const button = { alignItems: "center", justifyContent: "center", height: 28, borderRadius: 8, cursor: "pointer" } as const;
const hover = () => ({ backgroundColor: color("eg-hover") });
const weekdays = ["一", "二", "三", "四", "五", "六", "日"];

type Reminder = ReminderChoice | "due" | "snooze10" | "later";
type ScheduleOptions = { reminder_at: number | null; repeat_rule: string | null; scope: string };

export function isOverdue(todo: Todo): boolean {
  if (todo.completed) return false;
  return todo.due_at == null ? !!todo.due_date && todo.due_date < day(new Date()) : todo.due_at < Date.now();
}

export function dueLabel(todo: Todo): string {
  const timed = todo.due_at == null ? "" : local(new Date(todo.due_at));
  const date = timed.slice(0, 10) || todo.due_date;
  if (!date) return "";
  const now = new Date();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const label = date === day(now) ? "今天" : date === day(tomorrow) ? "明天" : date;
  return `${isOverdue(todo) ? "已逾期 " : ""}${label}${timed ? ` ${timed.slice(11)}` : ""}`;
}

function timestamp(date: string, hour: string, minute: string, original: number | null) {
  if (!/^\d{1,2}$/.test(hour) || !/^\d{1,2}$/.test(minute) || +hour > 23 || +minute > 59) return null;
  const value = `${date}T${pad(+hour)}:${pad(+minute)}`;
  // Preserve seconds and the original offset during a repeated DST hour.
  if (original != null && local(new Date(original)) === value) return original;
  const parsed = new Date(value);
  return local(parsed) === value && parsed.getTime() >= 0 ? parsed.getTime() : null;
}

export function DuePicker(props: { todo: () => Todo; save: (value: number | null, options: ScheduleOptions) => boolean }) {
  const open = menuState();
  const tab = signal<"date" | "reminder" | "repeat">("date");
  const reminder = signal<Reminder>("none");
  const customDay = signal("");
  const customHour = signal("");
  const customMinute = signal("");
  const repeat = signal<RepeatRule | null>(null);
  const scope = signal<RepeatEditScope>("single");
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
    if (customDay() === selected() && reminder() !== "custom") customDay.set(day(date));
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
      tab.set("date");
      repeat.set(todo.repeat_rule);
      scope.set("single");
      reminder.set(todo.due_at != null && todo.reminder_at === todo.due_at ? "due" : inferReminderChoice(day(date), todo.reminder_at));
      const custom = todo.reminder_at == null ? date : new Date(todo.reminder_at);
      customDay.set(day(custom));
      customHour.set(pad(custom.getHours()));
      customMinute.set(pad(custom.getMinutes()));
    }
    open.set(show);
  }
  function reminderTime(due: number) {
    switch (reminder()) {
      case "none": return null;
      case "due": return due;
      case "same-day-9": return localReminderTime(selected(), 0);
      case "previous-day-9": return localReminderTime(selected(), -1);
      case "snooze10": return snoozeReminderAt();
      case "later": return laterTodayReminderAt();
      case "custom": return timestamp(customDay(), customHour(), customMinute(), props.todo().reminder_at);
    }
  }
  function submit(clear = false) {
    if (clear) {
      if (props.save(null, { reminder_at: null, repeat_rule: null, scope: scope() })) open.set(false);
      return;
    }
    const due = timestamp(selected(), hour(), minute(), props.todo().due_at);
    if (due == null) {
      tab.set("date");
      return error.set("时 0–23，分 0–59");
    }
    const at = reminderTime(due);
    if (reminder() !== "none" && (at == null || at < 0)) {
      tab.set("reminder");
      return error.set("提醒日期或时间无效");
    }
    if (props.save(due, { reminder_at: at, repeat_rule: repeat(), scope: scope() })) open.set(false);
  }
  function option(id: string, label: string, active: () => boolean, choose: () => void) {
    return <View role="button" testID={`due-${id}`} accessibilityLabel={label} hoverStyle={hover()}
      style={{ ...button, flex: 1, backgroundColor: active() ? color("eg-subtle") : "transparent" }}
      onPress={() => { choose(); error.set(""); }}>
      <Text style={{ fontSize: 13, color: active() ? color("eg-accent-ink") : color("foreground"), fontWeight: active() ? 700 : 400 }}>{label}</Text>
    </View>;
  }
  function reminderOption(value: Reminder, label: string) {
    return option(`reminder-${value}`, label, () => reminder() === value, () => reminder.set(value));
  }
  function repeatOption(value: RepeatRule | null, label: string) {
    return option(`repeat-${value ?? "none"}`, label, () => repeat() === value, () => repeat.set(value));
  }
  function timeField(id: string, label: string, field: typeof hour, width = 40) {
    return <Input testID={`due-${id}`} accessibilityLabel={label} value={field()} selectTextOnFocus
      style={{ width, height: 28, textAlign: "center", fontSize: 14, color: color("foreground"), backgroundColor: color("card"), borderWidth: 1, borderColor: color("eg-control-border"), borderRadius: 7 }}
      onChange={e => { field.set(e.value); error.set(""); }} onSubmit={() => submit()} />;
  }
  function cell(index: number) {
    const date = () => cells()[index];
    const active = () => day(date()) === selected();
    const current = () => day(date()) === today();
    return (
      <View role="button" testID={`due-day-${day(date())}`} accessibilityLabel={day(date())}
        onPress={() => select(date())} hoverStyle={hover()}
        style={{ ...button, width: 36, height: 24, borderWidth: 1, borderColor: current() ? color("eg-date-selected") : "transparent",
          backgroundColor: active() ? color("primary") : "transparent" }}>
        <Text style={{ fontSize: 12, fontWeight: active() || current() ? 700 : 400,
          color: active() ? color("primary-foreground") : date().getMonth() === month().getMonth() ? color("foreground") : color("muted-foreground") }}>{date().getDate()}</Text>
      </View>
    );
  }
  return (
    <Popover open={open()} onOpenChange={e => toggle(e.open)} align="end" offset={4} margin={6}
      popupStyle={{ width: 274, padding: 10, borderWidth: 1, borderColor: color("eg-popup-border"), backgroundColor: color("popover"), backdropFilter: "blur(14px)", borderRadius: 14, boxShadow: `0 6px 18px ${color("eg-shadow")}` }}
      trigger={<View testID={`due-${props.todo().id}`} role="button" accessibilityLabel="设置预计完成时间"
        style={{ ...taskIcon, backgroundColor: dueLabel(props.todo()) ? color("eg-subtle") : "transparent" }} hoverStyle={hover()}>
        <Image src={clock} style={{ width: 17, height: 17, tintColor: dueLabel(props.todo()) ? color("eg-accent-ink") : color("muted-foreground") }} />
      </View>}>
      <View style={{ ...row, gap: 4, marginBottom: 4 }}>
        {option("tab-date", "日期", () => tab() === "date", () => tab.set("date"))}
        {option("tab-reminder", "系统提醒", () => tab() === "reminder", () => tab.set("reminder"))}
        {option("tab-repeat", "重复", () => tab() === "repeat", () => tab.set("repeat"))}
      </View>
      {tab() === "date" && <View>
        <View style={{ ...row, justifyContent: "space-between" }}>
          <View role="button" testID="due-prev" accessibilityLabel="上个月" style={{ ...button, width: 32 }} hoverStyle={hover()} onPress={() => changeMonth(-1)}><Text style={{ fontSize: 19, color: color("foreground") }}>‹</Text></View>
          <Text style={{ fontWeight: 700, color: color("foreground"), fontSize: 14 }}>{`${month().getFullYear()}年${month().getMonth() + 1}月`}</Text>
          <View role="button" testID="due-next" accessibilityLabel="下个月" style={{ ...button, width: 32 }} hoverStyle={hover()} onPress={() => changeMonth(1)}><Text style={{ fontSize: 19, color: color("foreground") }}>›</Text></View>
        </View>
        <View style={{ ...row, height: 22 }}>
          {weekdays.map(label => <Text style={{ width: 36, textAlign: "center", fontSize: 11, color: color("muted-foreground") }}>{label}</Text>)}
        </View>
        {[0, 1, 2, 3, 4, 5].map(week => <View style={row}>{weekdays.map((_, i) => cell(week * 7 + i))}</View>)}
      </View>}
      {tab() === "reminder" && <View style={{ gap: 6, paddingVertical: 6 }}>
        <View style={{ ...row, gap: 4 }}>
          {reminderOption("none", "不提醒")}
          {reminderOption("due", "到期时")}
          {reminderOption("custom", "自定义")}
        </View>
        <View style={{ ...row, gap: 4 }}>
          {reminderOption("same-day-9", "当天 09:00")}
          {reminderOption("previous-day-9", "前一天 09:00")}
        </View>
        <View style={{ ...row, gap: 4 }}>
          {reminderOption("snooze10", "10 分钟后")}
          {reminderOption("later", "今天晚些时候")}
        </View>
        {reminder() === "custom" && <View style={{ gap: 6 }}>
          <Text style={{ color: color("muted-foreground"), fontSize: 12 }}>提醒日期（YYYY-MM-DD）和时间</Text>
          <View style={{ ...row, gap: 6 }}>
            {timeField("reminder-date", "提醒日期", customDay, 132)}
            {timeField("reminder-hour", "提醒小时", customHour)}<Text style={{ color: color("foreground") }}>:</Text>{timeField("reminder-minute", "提醒分钟", customMinute)}
          </View>
        </View>}
      </View>}
      {tab() === "repeat" && <View style={{ gap: 6, paddingVertical: 6 }}>
        <View style={{ ...row, gap: 4 }}>
          {repeatOption(null, "不重复")}
          {repeatOption("daily", "每天")}
          {repeatOption("weekdays", "工作日")}
        </View>
        <View style={{ ...row, gap: 4 }}>
          {repeatOption("weekly", "每周")}
          {repeatOption("monthly", "每月")}
        </View>
        {!!props.todo().repeat_rule && <View style={{ gap: 6, marginTop: 10 }}>
          <Text style={{ color: color("muted-foreground"), fontSize: 12 }}>修改范围</Text>
          <View style={{ ...row, gap: 4 }}>
            {option("scope-single", "仅本次", () => scope() === "single", () => scope.set("single"))}
            {option("scope-future", "本次及以后", () => scope() === "future", () => scope.set("future"))}
          </View>
        </View>}
      </View>}
      <View style={{ ...row, height: 39, gap: 5, marginTop: 4, borderTopWidth: 1, borderColor: color("border") }}>
        <Text style={{ flex: 1, fontSize: 12, color: error() ? color("eg-danger-ink") : color("muted-foreground") }}>{error() || `预计完成  ${selected().slice(5).replace("-", "/")}`}</Text>
        {timeField("hour", "小时", hour)}<Text style={{ color: color("foreground") }}>:</Text>{timeField("minute", "分钟", minute)}
      </View>
      <View style={{ ...row, gap: 4 }}>
        <View role="button" testID="due-today" style={{ ...button, width: 46 }} hoverStyle={hover()} onPress={() => quick(0)}><Text style={{ color: color("foreground"), fontSize: 13 }}>今天</Text></View>
        <View role="button" testID="due-tomorrow" style={{ ...button, width: 46 }} hoverStyle={hover()} onPress={() => quick(1)}><Text style={{ color: color("foreground"), fontSize: 13 }}>明天</Text></View>
        <View style={{ flex: 1 }} />
        {!!dueLabel(props.todo()) && !props.todo().repeat_rule && <View role="button" testID="due-clear" style={{ ...button, width: 44 }} hoverStyle={hover()} onPress={() => submit(true)}><Text style={{ color: color("eg-danger-ink"), fontSize: 13 }}>清除</Text></View>}
        <View role="button" testID="due-save" style={{ ...button, width: 58, backgroundColor: color("primary") }} onPress={() => submit()}><Text style={{ color: color("primary-foreground"), fontWeight: 700, fontSize: 13 }}>保存</Text></View>
      </View>
    </Popover>
  );
}
