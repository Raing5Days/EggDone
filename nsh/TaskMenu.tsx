import { color } from "./theme";
import { cleanup, effect, Image, signal, untracked, Text, View } from "nsh";
import { Popover } from "nsh/base";
import type { Todo } from "./types";
import trash from "./trash.svg";

export const taskIcon = { width: 29, height: 32, borderRadius: 8, alignItems: "center", justifyContent: "center", cursor: "pointer" } as const;

// Popovers own the keyboard until they close, including when a row unmounts.
export const openMenus = signal(0);
export function menuState() {
  const open = signal(false);
  effect(() => {
    if (!open()) return;
    untracked(() => openMenus.update(n => n + 1));
    cleanup(() => untracked(() => openMenus.update(n => n - 1)));
  });
  return open;
}

function DeleteButton(props: { todo: () => Todo; onPress?: () => void }) {
  return <View testID={`delete-${props.todo().id}`} role="button" accessibilityLabel="删除" style={taskIcon}
    hoverStyle={{ backgroundColor: color("eg-danger-hover") }} onPress={props.onPress}>
    <Image src={trash} style={{ width: 17, height: 17, tintColor: color("eg-danger-icon") }} />
  </View>;
}

function RepeatDeleteTask(props: { todo: () => Todo; remove: (t: Todo, scope?: string) => void }) {
  const open = menuState();
  const button = { alignItems: "center", justifyContent: "center", height: 30, borderRadius: 8, cursor: "pointer" } as const;
  function remove(scope?: string) {
    open.set(false);
    props.remove(props.todo(), scope);
  }
  return (
    <Popover open={open()} onOpenChange={e => open.set(e.open)} trigger={<DeleteButton todo={props.todo} />} align="end" offset={4} margin={8}
      popupStyle={{ width: 225, padding: 10, gap: 4, borderRadius: 14, borderWidth: 1, borderColor: color("eg-popup-border"),
        backgroundColor: color("popover"), backdropFilter: "blur(14px)", boxShadow: `0 6px 18px ${color("eg-shadow")}` }}>
      <Text style={{ fontSize: 13, color: color("foreground"), numberOfLines: 2, fontWeight: 700 }}>{`删除「${props.todo().title}」？`}</Text>
      <View role="button" testID="delete-single" style={{ ...button, backgroundColor: color("secondary") }} onPress={() => remove("single")}><Text style={{ color: color("foreground"), fontSize: 13 }}>仅删除本次</Text></View>
      <View role="button" testID="delete-series" style={{ ...button, backgroundColor: color("eg-danger-hover") }} onPress={() => remove("series")}><Text style={{ color: color("destructive"), fontSize: 13 }}>删除整个系列（不可撤销）</Text></View>
      <View role="button" testID="delete-cancel" style={button} onPress={() => open.set(false)}><Text style={{ color: color("muted-foreground"), fontSize: 13 }}>取消</Text></View>
    </Popover>
  );
}

export function DeleteTask(props: { todo: () => Todo; remove: (t: Todo, scope?: string) => void }) {
  return props.todo().repeat_series_uuid
    ? <RepeatDeleteTask todo={props.todo} remove={props.remove} />
    : <DeleteButton todo={props.todo} onPress={() => props.remove(props.todo())} />;
}
