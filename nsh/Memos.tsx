import { Image, List, Text, View } from "nsh";
import type { Memo, TodoGroup } from "../src/lib/types";
import pin from "./pin.svg";
import trash from "./trash.svg";
import { Groups, type GroupCommand } from "./Groups";
import { MemoEditor } from "./MemoEditor";
import { memoPreview } from "./MemoContent";
import { fontScale } from "./Settings";
import { taskIcon } from "./TaskMenu";

const ink = "#392F21";
const muted = "#796F60";
const line = "#EDE5D6";
const row = { flexDirection: "row", alignItems: "center" } as const;

export interface MemosProps {
  memos: () => Memo[];
  groups: () => TodoGroup[];
  dispatchGroup: (command: GroupCommand) => boolean;
  expanded: () => number | null;
  setExpanded: (id: number | null) => void;
  narrow: () => boolean;
  save: (id: number, title: string, content: string) => boolean;
  move: (memo: Memo, groupUuid: string | null) => boolean;
  pin: (memo: Memo) => boolean;
  remove: (memo: Memo) => void;
}

export function Memos(props: MemosProps) {
  function titleOf(memo: Memo) {
    return memo.title.trim() || "未命名笔记";
  }

  return (
    <List testID="memo-list" each={props.memos()} keyExtractor={m => String(m.id)} estimatedItemSize={64}
      style={{ flex: 1, minHeight: 0 }} contentStyle={{ gap: 6 }}>
      {item => (
        <View testID={`memo-${item().id}`}
          style={{ paddingHorizontal: props.expanded() === item().id ? 10 : 7, paddingVertical: props.expanded() === item().id ? 10 : 6,
            minHeight: props.expanded() === item().id ? undefined : 50, gap: 5, borderWidth: 1,
            borderColor: props.expanded() === item().id ? "#E0CD9E" : item().pinned ? "#F2D587" : line,
            borderRadius: props.expanded() === item().id ? 14 : 12,
            backgroundColor: item().pinned ? (props.expanded() === item().id ? "#FFF9EA" : "#FFF6D9") : "#FFFFFF" }}>
          {props.expanded() === item().id ? (
            <MemoEditor memo={item} groups={props.groups} dispatchGroup={props.dispatchGroup} narrow={props.narrow}
              save={props.save} move={props.move} pin={props.pin} remove={props.remove}
              collapse={() => props.setExpanded(null)} />
          ) : (
            <View style={{ ...row, gap: 4 }}>
              <View style={{ width: 3, alignSelf: "stretch", marginVertical: 3, borderRadius: 2, backgroundColor: item().pinned ? "#E2A316" : "#ECE0C8" }} />
              <View testID={`memo-open-${item().id}`} role="button" accessibilityLabel={`打开笔记 ${titleOf(item())}`}
                onPress={() => props.setExpanded(item().id)}
                style={{ flex: 1, minWidth: 0, paddingHorizontal: 5, paddingVertical: 4, borderRadius: 7, cursor: "pointer" }}
                hoverStyle={{ backgroundColor: "#FFF4D6" }}>
                <Text style={{ fontSize: 14 * fontScale(), fontWeight: 700, color: ink, numberOfLines: 1 }}>{titleOf(item())}</Text>
                <Text testID={`memo-preview-${item().id}`}
                  style={{ fontSize: 12 * fontScale(), lineHeight: Math.round(17 * fontScale()), color: muted, numberOfLines: 2 }}>
                  {memoPreview(item().content) || "暂无内容，点击编辑"}
                </Text>
              </View>
              <Groups compact={() => props.narrow() || fontScale() > 1.15} groups={props.groups}
                selected={() => item().group_uuid} taskId={item().id} dispatch={props.dispatchGroup}
                onSelect={uuid => props.move(item(), uuid)} />
              <View testID={`memo-pin-${item().id}`} role="button" accessibilityLabel={item().pinned ? "取消置顶" : "置顶笔记"}
                accessibilityState={{ pressed: item().pinned }}
                style={{ ...taskIcon, backgroundColor: item().pinned ? "#FFE395" : "transparent" }}
                hoverStyle={{ backgroundColor: "#FFE8A0" }} onPress={() => props.pin(item())}>
                <Image src={pin} style={{ width: 17, height: 17, tintColor: item().pinned ? "#805100" : muted }} />
              </View>
              <View testID={`memo-delete-${item().id}`} role="button" accessibilityLabel="删除笔记"
                style={taskIcon} hoverStyle={{ backgroundColor: "#FFE9E2" }} onPress={() => props.remove(item())}>
                <Image src={trash} style={{ width: 17, height: 17, tintColor: "#B55946" }} />
              </View>
            </View>
          )}
        </View>
      )}
    </List>
  );
}
