import { color } from "./theme";
import { menuState } from "./TaskMenu";
import { List, signal, Text, View } from "nsh";
import { Input, Popover } from "nsh/base";
import type { TodoGroup } from "./types";
import { fontScale } from "./Settings";

export type GroupCommand =
  | { op: "groups" }
  | { op: "create_group"; name: string }
  | { op: "rename_group"; uuid: string; name: string }
  | { op: "color_group"; uuid: string; color: string }
  | { op: "reorder_groups"; uuids: string[] }
  | { op: "delete_group"; uuid: string };

const groupTokens = {
  yellow: "eg-group-yellow", green: "eg-group-green", blue: "eg-group-blue",
  peach: "eg-group-peach", lavender: "eg-group-lavender", gray: "eg-group-gray",
} as const;
const row = { flexDirection: "row", alignItems: "center", gap: 4 } as const;
const button = { height: 32, justifyContent: "center", paddingHorizontal: 7, borderRadius: 8, cursor: "pointer" } as const;
const hover = () => ({ backgroundColor: color("eg-hover") });

function groupColor(name?: string) {
  const key = name && Object.prototype.hasOwnProperty.call(groupTokens, name) ? name as keyof typeof groupTokens : "gray";
  return color(groupTokens[key]);
}

export function Groups(props: {
  groups: () => TodoGroup[];
  taskId?: number;
  compact?: () => boolean;
  selected: () => string | null;
  dispatch: (command: GroupCommand) => boolean;
  onSelect: (uuid: string | null) => boolean;
}) {
  const moving = props.taskId !== undefined;
  const open = menuState();
  const expanded = signal<string | null>(null);
  const managed = () => props.groups().find(g => g.uuid === expanded());
  const current = () => props.groups().find(g => g.uuid === props.selected());
  function choose(uuid: string | null) {
    if (props.onSelect(uuid)) open.set(false);
  }
  const name = signal("");
  const rename = signal<string | null>(null);
  const palette = signal<string | null>(null);
  const deleting = signal<string | null>(null);

  function reset() {
    name.set("");
    rename.set(null);
    palette.set(null);
    deleting.set(null);
  }

  function manage(uuid: string | null) {
    reset();
    expanded.set(uuid === expanded() ? null : uuid);
  }

  function save() {
    const uuid = rename();
    const value = name().trim();
    if (value && props.dispatch(uuid ? { op: "rename_group", uuid, name: value } : { op: "create_group", name: value })) reset();
  }

  function reorder(direction: number) {
    const uuid = expanded();
    if (!uuid) return;
    const uuids = props.groups().map(g => g.uuid);
    const index = uuids.indexOf(uuid);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= uuids.length) return;
    uuids.splice(index, 1);
    uuids.splice(target, 0, uuid);
    props.dispatch({ op: "reorder_groups", uuids });
  }

  function action(id: string | (() => string), label: string, press: () => void, danger = false, disabled = () => false) {
    return (
      <View role="button" testID={typeof id === "string" ? id : id()}
        accessibilityState={{ disabled: disabled() }} onPress={() => { if (!disabled()) press(); }}
        style={{ ...button, opacity: disabled() ? 0.4 : 1 }} hoverStyle={disabled() ? undefined : hover()}>
        <Text style={{ fontSize: 12 * fontScale(), color: danger ? color("eg-danger-ink") : color("foreground") }}>{label}</Text>
      </View>
    );
  }

  function swatch(color: string, label: string) {
    return (
      <View testID={`group-color-${color}`} role="button" accessibilityLabel={label}
        style={{ width: 28, height: 28, borderRadius: 14, cursor: "pointer", backgroundColor: groupColor(color) }}
        onPress={() => {
          const uuid = palette();
          if (uuid && props.dispatch({ op: "color_group", uuid, color })) palette.set(null);
        }} />
    );
  }

  function option(id: string, label: string, uuid: string | null) {
    return (
      <View role="button" testID={id} onPress={() => choose(uuid)} hoverStyle={hover()}
        style={{ ...button, ...row, flex: 1, minWidth: 0, gap: 6, paddingHorizontal: 6,
          backgroundColor: props.selected() === uuid ? color("accent") : "transparent" }}>
        <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: uuid ? groupColor("yellow") : groupColor("gray") }} />
        <Text style={{ flex: 1, numberOfLines: 1, fontSize: 13 * fontScale(), color: color("foreground") }}>{label}</Text>
      </View>
    );
  }

  return (
    <Popover open={open()} onOpenChange={e => { manage(null); open.set(e.open); }}
      align={moving ? "end" : "start"} offset={5} margin={10}
      popupStyle={{ width: moving ? 268 : 316, padding: 8, gap: 4, borderRadius: 14, borderWidth: 1,
        borderColor: color("eg-popup-border"), backgroundColor: color("eg-popup"), backdropFilter: "blur(14px)",
        boxShadow: `0 6px 18px ${color("eg-shadow")}` }}
      trigger={
        <View role="button" accessibilityLabel={current()?.name ?? (moving ? "移动到分组" : "分组")} testID={moving ? `move-${props.taskId}` : "groups-open"} hoverStyle={hover()}
          style={{ ...button, ...row, gap: 6, justifyContent: "flex-start", maxWidth: moving ? 74 : 372,
            backgroundColor: moving ? color("muted") : color("secondary") }}>
          <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: groupColor(current()?.color) }} />
          {!props.compact?.() && <Text style={{ flexShrink: 1, numberOfLines: 1, fontSize: 12 * fontScale(), color: color("foreground") }}>
            {current()?.name ?? (moving ? "分组" : props.selected() === "all" ? "全部分组" : "未分组")}
          </Text>}
          <Text style={{ color: color("muted-foreground"), fontSize: 11 }}>{open() ? "▴" : "▾"}</Text>
        </View>
      }>
      {moving && <Text style={{ padding: 5, color: color("muted-foreground"), fontSize: 12 * fontScale() }}>移动到分组</Text>}
      {/* Keep the two header rows fixed. A toolbar inside the last list item is clipped. */}
      {!moving && managed() ? (
        <View testID="group-management" style={{ gap: 4 }}>
          <View style={{ ...row, height: 32, paddingLeft: 7, borderRadius: 8, backgroundColor: deleting() ? color("eg-danger-bg") : color("secondary") }}>
            <Text style={{ flex: 1, fontSize: 13 * fontScale(), fontWeight: 600, color: color("foreground"), numberOfLines: 1 }}>
              {`${deleting() ? "删除" : "管理"} · ${managed()?.name}`}
            </Text>
            {action("group-done", "完成", () => manage(null))}
          </View>
          {palette() ? (
            <View style={{ ...row, justifyContent: "space-between" }}>
              {swatch("yellow", "黄色")}{swatch("green", "绿色")}{swatch("blue", "蓝色")}
              {swatch("peach", "桃色")}{swatch("lavender", "紫色")}{swatch("gray", "灰色")}
              {action("group-color-cancel", "取消", () => palette.set(null))}
            </View>
          ) : deleting() ? (
            <View style={row}>
              <Text style={{ flex: 1, color: color("foreground"), fontSize: 12 * fontScale() }}>任务和笔记将移至未分组</Text>
              {action("group-cancel-delete", "取消", () => deleting.set(null))}
              {action("group-confirm-delete", "确认删除", () => {
                const uuid = deleting();
                if (uuid && props.dispatch({ op: "delete_group", uuid })) manage(null);
              }, true)}
            </View>
          ) : (
            <View style={{ ...row, justifyContent: "space-between" }}>
              {action(() => `group-rename-${managed()?.id}`, "改名", () => { reset(); rename.set(expanded()); name.set(managed()?.name ?? ""); })}
              {action(() => `group-color-${managed()?.id}`, "颜色", () => { reset(); palette.set(expanded()); })}
              {action(() => `group-up-${managed()?.id}`, "上移", () => reorder(-1), false, () => expanded() === props.groups()[0]?.uuid)}
              {action(() => `group-down-${managed()?.id}`, "下移", () => reorder(1), false, () => expanded() === props.groups().at(-1)?.uuid)}
              {action(() => `group-delete-${managed()?.id}`, "删除", () => { reset(); deleting.set(expanded()); }, true)}
            </View>
          )}
        </View>
      ) : (
        <View style={{ ...row, gap: 4 }}>
          {!moving && option("group-select-all", "全部分组", "all")}
          {option("group-select-ungrouped", "未分组", null)}
        </View>
      )}
      {props.groups().length > 0 && (
        <List testID="group-list" each={props.groups()} keyExtractor={g => g.uuid} estimatedItemSize={36}
          numColumns={2} contentStyle={{ columnGap: 4, rowGap: 2 }}
          style={{ height: Math.min(Math.ceil(props.groups().length / 2) * 36, moving ? 144 : 108) }}>
          {item => (
            <View style={{ borderRadius: 10, paddingVertical: 2, backgroundColor: props.selected() === item().uuid ? color("accent") : "transparent" }}>
              <View style={row}>
                <View testID={`group-select-${item().id}`} role="button" onPress={() => choose(item().uuid)}
                  style={{ ...button, ...row, flex: 1, minWidth: 0, justifyContent: "flex-start", gap: 4, paddingHorizontal: 5 }} hoverStyle={hover()}>
                  <View testID={`group-dot-${item().name}`} style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: groupColor(item().color) }} />
                  <Text style={{ flex: 1, numberOfLines: 1, color: color("foreground"), fontSize: 13 * fontScale(), fontWeight: 600 }}>{item().name}</Text>
                </View>
                {!moving && (
                  <View testID={`group-more-${item().id}`} role="button" accessibilityLabel={`管理分组 ${item().name}`}
                    accessibilityState={{ expanded: expanded() === item().uuid }} onPress={() => manage(item().uuid)}
                    style={{ ...button, width: 24, flexShrink: 0, paddingHorizontal: 0, alignItems: "center", backgroundColor: expanded() === item().uuid ? color("primary") : "transparent" }}
                    hoverStyle={expanded() === item().uuid ? undefined : hover()}>
                    <Text style={{ fontSize: 14, color: color("foreground"), numberOfLines: 1 }}>•••</Text>
                  </View>
                )}
              </View>
            </View>
          )}
        </List>
      )}
      {!moving && (
        <View style={{ ...row, backgroundColor: color("card"), borderRadius: 10, padding: 5, paddingLeft: 10 }}>
          <Input testID="group-input" placeholder={rename() ? "修改分组名称" : "新分组名称"} value={name()}
            style={{ flex: 1, minWidth: 0, height: 34, color: color("foreground"), fontSize: 14 * fontScale() }}
            onChange={e => name.set(e.value)} onSubmit={save} />
          {rename() !== null && action("group-cancel", "取消", reset)}
          <View role="button" testID={rename() ? "group-save" : "group-create"} style={{ ...button, backgroundColor: color("primary") }} onPress={save}>
            <Text style={{ fontSize: 13 * fontScale(), color: color("primary-foreground") }}>{rename() ? "保存" : "＋ 新建"}</Text>
          </View>
        </View>
      )}
    </Popover>
  );
}
