import { color } from "./theme";
import { menuState } from "./TaskMenu";
import { List, signal, Text, View } from "nsh";
import { Popover } from "nsh/base";
import type { Todo, TodoGroup } from "./types";
import type { Command } from "./Panel";
import { fontScale } from "./Settings";

const button = { height: 32, justifyContent: "center", paddingHorizontal: 7, borderRadius: 8, cursor: "pointer" } as const;
const hover = () => ({ backgroundColor: color("eg-hover") });

export function Batch(props: {
  visible: () => Todo[];
  groups: () => TodoGroup[];
  selection: () => number[] | null;
  setSelection: (ids: number[] | null) => void;
  dispatch: (command: Command) => boolean;
  totalDone: () => number;
}) {
  const open = menuState();
  const page = signal<"menu" | "move" | "delete" | "archive_completed" | "clear_completed">("menu");
  const count = () => props.selection()?.length ?? 0;

  function select(ids: number[] | null) {
    props.setSelection(ids);
    open.set(false);
  }

  function apply(command: (id: number) => Command) {
    const ids = props.selection()?.slice();
    if (!ids?.length) return;
    for (const [index, id] of ids.entries()) {
      if (!props.dispatch(command(id))) {
        select(ids.slice(index));
        return;
      }
    }
    select(null);
  }

  function confirm() {
    const op = page();
    if (op === "delete") apply(id => ({ op: "delete", id }));
    if ((op === "archive_completed" || op === "clear_completed") && props.totalDone() > 0 && props.dispatch({ op })) {
      open.set(false);
    }
  }

  function action(id: string, label: string, press: () => void, danger = false) {
    return (
      <View role="button" testID={`batch-${id}`} onPress={press} style={button} hoverStyle={hover()}>
        <Text style={{ numberOfLines: 1, fontSize: 12 * fontScale(), color: danger ? color("eg-danger-ink") : color("foreground") }}>{label}</Text>
      </View>
    );
  }

  return (
    <Popover open={open()} onOpenChange={e => { page.set("menu"); open.set(e.open); }}
      align="end" offset={5} margin={10}
      popupStyle={{ width: 218, padding: 8, gap: 4, borderRadius: 14, borderWidth: 1,
        borderColor: color("eg-popup-border"), backgroundColor: color("eg-popup"), backdropFilter: "blur(14px)",
        boxShadow: `0 6px 18px ${color("eg-shadow")}` }}
      trigger={
        <View role="button" testID="batch-open" accessibilityLabel="批量操作" hoverStyle={hover()}
          style={{ ...button, width: 29, height: 29, paddingHorizontal: 0, alignItems: "center",
            backgroundColor: props.selection() === null ? color("muted") : color("secondary") }}>
          <Text style={{ color: color("foreground"), fontSize: 18 }}>⋯</Text>
        </View>
      }>
      {page() === "menu" && props.selection() === null && (
        <View style={{ gap: 4 }}>
          {action("select", "批量选择", () => select([]))}
          {props.totalDone() > 0 && action("archive", "归档全部已完成", () => page.set("archive_completed"))}
          {props.totalDone() > 0 && action("clear", "清空全部已完成", () => page.set("clear_completed"), true)}
        </View>
      )}
      {page() === "menu" && props.selection() !== null && (
        <View style={{ gap: 4 }}>
          {action("select-all", "全选当前列表", () => select(props.visible().map(t => t.id)))}
          {count() > 0 && action("move", "移动到分组", () => page.set("move"))}
          {count() > 0 && action("complete", "标记为已完成", () => apply(id => ({ op: "toggle", id, completed: true })))}
          {count() > 0 && action("delete", "删除所选", () => page.set("delete"), true)}
          {action("exit", "退出批量选择", () => select(null))}
        </View>
      )}
      {page() === "move" && (
        <View style={{ gap: 4 }}>
          {action("move-ungrouped", "未分组", () => apply(id => ({ op: "move", id, group_uuid: null })))}
          {props.groups().length > 0 && (
            <List each={props.groups()} keyExtractor={g => g.uuid} estimatedItemSize={32}
              numColumns={2} contentStyle={{ columnGap: 4, rowGap: 2 }}
              style={{ height: Math.min(Math.ceil(props.groups().length / 2) * 32, 160) }}>
              {item => action(`move-${item().id}`, item().name, () => apply(id => ({ op: "move", id, group_uuid: item().uuid })))}
            </List>
          )}
          {action("back", "返回", () => page.set("menu"))}
        </View>
      )}
      {page() !== "menu" && page() !== "move" && (
        <View style={{ padding: 8, gap: 4, borderRadius: 10, backgroundColor: page() === "archive_completed" ? color("secondary") : color("eg-danger-bg") }}>
          <Text testID="batch-prompt" style={{ color: color("foreground"), fontSize: 13 * fontScale() }}>
            {page() === "delete" ? `删除所选的 ${count()} 项任务？` :
              `${page() === "archive_completed" ? "归档" : "清空"}所有分组中已完成的 ${props.totalDone()} 项任务？`}
          </Text>
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 4 }}>
            {action("cancel", "取消", () => page.set("menu"))}
            {action("confirm", page() === "delete" ? "确认删除" : page() === "archive_completed" ? "确认归档" : "确认清空",
              confirm, page() !== "archive_completed")}
          </View>
        </View>
      )}
    </Popover>
  );
}
