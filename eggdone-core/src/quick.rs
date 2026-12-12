use crate::todos;
use chrono::{Datelike, Days, Local, Months, NaiveDate, NaiveTime, TimeZone};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};

pub fn syntax() -> Value {
    json!([
        "! #工作 明天 10:30 提前30分钟提醒 开会",
        "今天 写日报",
        "下周五 16:00 复盘",
        "2027-04-12T09:00 体检",
        "工作日 09:00 提醒 08:45 晨会",
        "important tomorrow at 6 pm daily Write report",
        "weekly Friday Review",
        "monthly Pay rent"
    ])
}

#[derive(Default, Serialize)]
struct Draft {
    title: String,
    group_uuid: Option<String>,
    priority: i64,
    due_at: Option<i64>,
    reminder_at: Option<i64>,
    repeat_rule: Option<&'static str>,
}

pub fn parse(connection: &Connection, input: &str) -> Result<Value, String> {
    serde_json::to_value(draft(connection, input, Local::now().date_naive())?)
        .map_err(|e| e.to_string())
}

pub fn add(
    connection: &mut Connection,
    input: &str,
    group_uuid: Option<String>,
) -> Result<Value, String> {
    let tx = connection.savepoint().map_err(db_error)?;
    let item = draft(&tx, input, Local::now().date_naive())?;
    let mut todo =
        todos::create_todo_in_connection(&tx, &item.title, item.group_uuid.or(group_uuid))?;
    let id = tx.last_insert_rowid();
    if let Some(due) = item.due_at {
        // The shared schedule setter opens its own transaction. Initialize this new
        // row inside the savepoint so a failed schedule cannot leave a partial task.
        let next = item
            .repeat_rule
            .map(|rule| next_date(due, rule))
            .transpose()?;
        let changed = tx
            .execute(
                "UPDATE todos SET due_at = ?1, reminder_at = ?2, repeat_rule = ?3,
             repeat_next_due_date = ?4, repeat_series_uuid = CASE WHEN ?3 IS NOT NULL THEN uuid END
             WHERE id = ?5",
                params![due, item.reminder_at, item.repeat_rule, next, id],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Err("设置任务日程失败".into());
        }
    }
    // This setter also reads back the final schedule using the shared Todo mapper.
    if item.priority == 1 || item.due_at.is_some() {
        todo = todos::set_todo_priority_in_connection(&tx, id, item.priority)?;
    }
    let result = serde_json::to_value(todo).map_err(|e| e.to_string())?;
    tx.commit().map_err(db_error)?;
    Ok(result)
}

fn db_error(error: rusqlite::Error) -> String {
    format!("快速添加任务失败：{error}")
}

fn next_date(due: i64, rule: &str) -> Result<String, String> {
    let date = Local
        .timestamp_millis_opt(due)
        .single()
        .ok_or("到期时间无效")?
        .date_naive();
    let next = match rule {
        "daily" => date.succ_opt(),
        "weekly" => date.checked_add_days(Days::new(7)),
        "monthly" => date.checked_add_months(Months::new(1)),
        "weekdays" => date.checked_add_days(Days::new(match date.weekday().number_from_monday() {
            5 => 3,
            6 => 2,
            _ => 1,
        })),
        _ => return Err("重复规则无效".into()),
    };
    Ok(next.ok_or("重复日期超出范围")?.to_string())
}

fn timestamp(date: NaiveDate, time: NaiveTime) -> Result<i64, String> {
    Local
        .from_local_datetime(&date.and_time(time))
        .earliest()
        .map(|t| t.timestamp_millis())
        .filter(|&t| t >= 0)
        .ok_or_else(|| "本地时间无效".into())
}

fn weekday(today: NaiveDate, target: u32, next: bool) -> NaiveDate {
    let current = today.weekday().num_days_from_monday();
    let offset = if next {
        7 - current + target
    } else {
        (7 + target - current) % 7
    };
    today + Days::new(offset.into())
}

fn clock(text: &str, allow_hour: bool) -> Option<NaiveTime> {
    let (text, suffix) = if let Some(t) = text.strip_suffix("am") {
        (t, Some(false))
    } else if let Some(t) = text.strip_suffix("pm") {
        (t, Some(true))
    } else {
        (text, None)
    };
    let (hour, minute) = match text.split_once([':', '：']) {
        Some((h, m)) if m.len() == 2 && m.bytes().all(|b| b.is_ascii_digit()) => {
            (h, m.parse().ok()?)
        }
        None if allow_hour || suffix.is_some() => (text, 0),
        _ => return None,
    };
    if hour.len() > 2 || !hour.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let mut hour: u32 = hour.parse().ok()?;
    if let Some(pm) = suffix {
        if !(1..=12).contains(&hour) {
            return None;
        }
        hour = hour % 12 + if pm { 12 } else { 0 };
    }
    NaiveTime::from_hms_opt(hour, minute, 0)
}

fn read_clock(words: &[&str], reminder: bool) -> Option<(NaiveTime, usize)> {
    let mut i = 0;
    if reminder {
        match *words.first()? {
            "remind" => i = if words.get(1) == Some(&"me") { 2 } else { 1 },
            "提醒" => i = 1,
            word => {
                return clock(word.strip_prefix("提醒")?.trim_start_matches('在'), true)
                    .map(|t| (t, 1))
            }
        }
    }
    let at = matches!(words.get(i), Some(&"at" | &"在"));
    i += usize::from(at);
    let mut text = words.get(i)?.to_string();
    i += 1;
    if let Some(&suffix @ ("am" | "pm")) = words.get(i) {
        text.push_str(suffix);
        i += 1;
    }
    Some((clock(&text, reminder || at)?, i))
}

// Chinese date and repeat markers can touch the title. Keep hashtags intact
// and retain commas as title punctuation even when nearby tokens are removed.
fn tokens(input: &str) -> Vec<&str> {
    let mut words = Vec::new();
    for chunk in input.split_whitespace() {
        let mut start = 0;
        for (index, ch) in chunk.char_indices() {
            let prefix = &chunk[start..index];
            if matches!(ch, ',' | '，') {
                if !prefix.is_empty() {
                    words.push(prefix);
                }
                start = index + ch.len_utf8();
                words.push(&chunk[index..start]);
            } else if !prefix.is_empty() && !prefix.starts_with('#') {
                let tail = &chunk[index..];
                let marker = [
                    "大后天",
                    "后天",
                    "明天",
                    "今天",
                    "每天",
                    "每周",
                    "每月",
                    "工作日",
                    "下星期",
                    "下周",
                    "提前",
                ]
                .iter()
                .any(|s| tail.starts_with(s));
                let weekday = tail.starts_with("星期") || tail.starts_with('周');
                if (marker && !(prefix.ends_with('大') && tail.starts_with("后天")))
                    || (weekday && !prefix.ends_with(['下', '每']))
                {
                    words.push(prefix);
                    start = index;
                }
            }
        }
        if start < chunk.len() {
            words.push(&chunk[start..]);
        }
    }
    words
}

fn draft(connection: &Connection, input: &str, today: NaiveDate) -> Result<Draft, String> {
    let input = input.trim();
    let plain = || Draft {
        title: input.to_owned(),
        ..Draft::default()
    };
    let mut result = Draft::default();
    let mut date = None;
    let mut time = None;
    let mut reminder = None;
    let mut advance = None;
    let mut title = Vec::new();
    let raw = tokens(input);
    let lower = input.to_ascii_lowercase();
    let words = tokens(&lower);
    let mut i = 0;
    while i < words.len() {
        let rest = &words[i..];
        let word = rest[0];
        let original = raw[i];
        i += 1;
        if i == 1 && matches!(word, "!" | "！" | "important") {
            result.priority = 1;
            continue;
        }
        if let Some(name) = original.strip_prefix('#') {
            if result.group_uuid.is_none() {
                result.group_uuid = connection.query_row(
                    "SELECT uuid FROM groups WHERE name = ?1 AND deleted_at IS NULL ORDER BY sort_order, created_at, id LIMIT 1",
                    [name], |row| row.get(0),
                ).optional().map_err(db_error)?;
                if result.group_uuid.is_some() {
                    continue;
                }
            }
            title.push(original);
            continue;
        }
        if reminder.is_none() && advance.is_none() {
            if let Some(minutes) = word
                .strip_prefix("提前")
                .and_then(|s| s.strip_suffix("分钟提醒"))
            {
                advance = Some(minutes.parse::<u32>().map_err(|_| "提前提醒分钟数无效")?);
                continue;
            }
            if let Some((t, count)) = read_clock(rest, true) {
                reminder = Some(t);
                i += count - 1;
                continue;
            }
        }
        if date.is_none() {
            if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(original) {
                let local = dt.with_timezone(&Local);
                date = Some(local.date_naive());
                result.due_at = Some(dt.timestamp_millis());
                continue;
            }
            if let Some((day, hour)) = word.split_once('t') {
                if let (Ok(d), Some(t)) = (day.parse::<NaiveDate>(), clock(hour, false)) {
                    date = Some(d);
                    time = Some(t);
                    continue;
                }
            }
            if let Ok(day) = word.parse::<NaiveDate>() {
                date = Some(day);
                continue;
            }
            if rest.starts_with(&["day", "after", "tomorrow"]) {
                date = Some(today + Days::new(2));
                i += 2;
                continue;
            }
            if matches!(word, "today" | "tomorrow") {
                date = Some(today + Days::new(u64::from(word == "tomorrow")));
                continue;
            }
            let next = usize::from(word == "next");
            if let Some(target) = [
                "monday",
                "tuesday",
                "wednesday",
                "thursday",
                "friday",
                "saturday",
                "sunday",
            ]
            .iter()
            .position(|day| Some(day) == rest.get(next))
            {
                date = Some(weekday(today, target as u32, next != 0));
                i += next;
                continue;
            }
        }
        if result.repeat_rule.is_none() {
            let rule = match rest {
                ["every", "day", ..] => Some("daily"),
                ["every", "week", ..] => Some("weekly"),
                ["every", "month", ..] => Some("monthly"),
                ["daily", ..] => Some("daily"),
                ["weekly", ..] => Some("weekly"),
                ["monthly", ..] => Some("monthly"),
                ["weekdays", ..] => Some("weekdays"),
                _ => None,
            };
            if rule.is_some() {
                result.repeat_rule = rule;
                i += usize::from(word == "every");
                continue;
            }
        }
        let mut left = original;
        if result.repeat_rule.is_none() {
            for (prefix, rule) in [
                ("每天", "daily"),
                ("工作日", "weekdays"),
                ("每周", "weekly"),
                ("每月", "monthly"),
            ] {
                if let Some(tail) = left.strip_prefix(prefix) {
                    result.repeat_rule = Some(rule);
                    left = if prefix == "每周"
                        && tail.starts_with(['一', '二', '三', '四', '五', '六', '日', '天'])
                    {
                        &left['每'.len_utf8()..]
                    } else {
                        tail
                    };
                    break;
                }
            }
        }
        if date.is_none() {
            for (days, prefix) in ["今天", "明天", "后天", "大后天"].iter().enumerate() {
                if let Some(tail) = left.strip_prefix(prefix) {
                    date = Some(today + Days::new(days as u64));
                    left = tail;
                    break;
                }
            }
            let day = left.strip_prefix('下').unwrap_or(left);
            if let Some(tail) = day.strip_prefix('周').or_else(|| day.strip_prefix("星期")) {
                if let Some(index) = "一二三四五六日天".chars().position(|c| tail.starts_with(c))
                {
                    date = Some(weekday(today, index.min(6) as u32, day != left));
                    left = &tail['一'.len_utf8()..];
                }
            }
        }
        if time.is_none() && result.due_at.is_none() {
            if left != original {
                if let Some(t) = clock(left, false) {
                    time = Some(t);
                    continue;
                }
            } else if let Some((t, count)) = read_clock(rest, false) {
                time = Some(t);
                i += count - 1;
                continue;
            }
        }
        if !left.is_empty() {
            title.push(left);
        }
    }
    if title.is_empty() {
        return Ok(plain());
    }
    let scheduled =
        date.is_some() || reminder.is_some() || advance.is_some() || result.repeat_rule.is_some();
    if !scheduled && result.group_uuid.is_none() && result.priority == 0 {
        return Ok(plain());
    }
    let mut previous_end = 0;
    for part in title {
        let start = part.as_ptr() as usize;
        if previous_end != 0 && previous_end != start && !matches!(part, "," | "，") {
            result.title.push(' ');
        }
        result.title.push_str(part);
        previous_end = start + part.len();
    }
    if scheduled || time.is_some() {
        // Keep explicit dates. An implicit weekday schedule starts on a workday.
        let date = date.unwrap_or_else(|| {
            if result.repeat_rule == Some("weekdays") && today.weekday().number_from_monday() > 5 {
                weekday(today, 0, false)
            } else {
                today
            }
        });
        // The preview has no due_date field. Use the core's default local hour.
        let due = match result.due_at {
            Some(t) => t,
            None => timestamp(
                date,
                time.unwrap_or(NaiveTime::from_hms_opt(18, 0, 0).ok_or("到期时间无效")?),
            )?,
        };
        result.due_at = Some(due);
        result.reminder_at = match advance {
            Some(n) => Some(
                due.checked_sub(i64::from(n) * 60_000)
                    .ok_or("提醒时间无效")?,
            ),
            None => reminder.map(|t| timestamp(date, t)).transpose()?,
        };
        if due < 0 || result.reminder_at.is_some_and(|t| t < 0) {
            return Err("到期或提醒时间无效".into());
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn database() -> Connection {
        let mut db = Connection::open_in_memory().unwrap();
        crate::db::migrate(&mut db).unwrap();
        db
    }

    fn group(db: &Connection, name: &str) -> String {
        let group = todos::create_group_in_connection(db, name).unwrap();
        json!(group)["uuid"].as_str().unwrap().into()
    }

    fn local(date: &str, hour: u32, minute: u32) -> i64 {
        timestamp(
            date.parse().unwrap(),
            NaiveTime::from_hms_opt(hour, minute, 0).unwrap(),
        )
        .unwrap()
    }

    #[test]
    fn implicit_weekdays_skip_the_weekend_for_due_and_reminder() {
        let db = database();
        for day in ["2026-07-18", "2026-07-19"] {
            let item = draft(&db, "工作日 09:00 提醒 08:45 晨会", day.parse().unwrap()).unwrap();
            assert_eq!(item.due_at, Some(local("2026-07-20", 9, 0)));
            assert_eq!(item.reminder_at, Some(local("2026-07-20", 8, 45)));
        }
    }

    #[test]
    fn relative_dates_use_local_calendar_and_monday_weeks() {
        let db = database();
        let today = "2026-07-18".parse().unwrap();
        for (token, day) in [
            ("今天", "2026-07-18"),
            ("明天", "2026-07-19"),
            ("星期天", "2026-07-19"),
            ("周六", "2026-07-18"),
            ("下周五", "2026-07-24"),
            ("next Friday", "2026-07-24"),
            ("day after tomorrow", "2026-07-20"),
            ("大后天", "2026-07-21"),
        ] {
            let item = draft(&db, &format!("{token} 写日报"), today).unwrap();
            assert_eq!(item.title, "写日报");
            assert_eq!(item.due_at, Some(local(day, 18, 0)), "{token}");
        }
    }

    #[test]
    fn bilingual_schedules_keep_reminder_separate() {
        let db = database();
        for text in [
            "！ 明天 18：00 提醒 09:00 每天 写日报",
            "Important TOMORROW at 6 pm remind me at 9am every day 写日报",
        ] {
            let item = draft(&db, text, "2026-07-18".parse().unwrap()).unwrap();
            assert_eq!(
                json!(item),
                json!({"title":"写日报", "priority":1, "group_uuid":null,
                "due_at":local("2026-07-19",18,0), "reminder_at":local("2026-07-19",9,0), "repeat_rule":"daily"})
            );
        }
    }

    #[test]
    fn plain_text_and_empty_title_fallback() {
        let db = database();
        for text in [
            "明天 10:30",
            "tomorrow 10:30",
            "#未知 写方案",
            "someday  讨论",
            "10:30 开会",
            "!紧急",
        ] {
            assert_eq!(
                parse(&db, text).unwrap(),
                json!({"title":text,"priority":0,"group_uuid":null,
                "due_at":null,"reminder_at":null,"repeat_rule":null})
            );
        }
        assert!(todos::list_todos_from_connection(&db).unwrap().is_empty());
        assert!(todos::list_groups_from_connection(&db).unwrap().is_empty());
    }

    #[test]
    fn add_resolves_active_group_and_persists_preview() {
        let mut db = database();
        let selected = group(&db, "生活");
        let work = group(&db, "工作");
        let text = "! #工作 2026-07-17T00:10 提前30分钟提醒 工作日 值班";
        let preview = parse(&db, text).unwrap();
        assert_eq!(preview["reminder_at"], local("2026-07-16", 23, 40));
        let created = add(&mut db, text, Some(selected.clone())).unwrap();
        for (key, value) in preview.as_object().unwrap() {
            assert_eq!(&created[key], value);
        }
        assert_eq!(created["group_uuid"], work);
        assert_eq!(created["repeat_series_uuid"], created["uuid"]);
        assert_eq!(created["repeat_next_due_date"], "2026-07-20");
        assert_eq!(
            json!(todos::list_todos_from_connection(&db).unwrap())[0],
            created
        );
        db.execute("UPDATE groups SET deleted_at = 1 WHERE uuid = ?1", [&work])
            .unwrap();
        let fallback = add(&mut db, "#工作 采购", Some(selected.clone())).unwrap();
        assert_eq!(fallback["title"], "#工作 采购");
        assert_eq!(fallback["group_uuid"], selected);
    }

    #[test]
    fn chinese_markers_and_punctuation_can_touch_the_title() {
        let db = database();
        let today = "2026-07-18".parse().unwrap();
        for (text, title, due) in [
            (
                "买菜，取快递明天",
                "买菜，取快递",
                local("2026-07-19", 18, 0),
            ),
            ("每周一09:30 发周报", "发周报", local("2026-07-20", 9, 30)),
            ("今天 带上 A,B", "带上 A,B", local("2026-07-18", 18, 0)),
        ] {
            let item = draft(&db, text, today).unwrap();
            assert_eq!(item.title, title);
            assert_eq!(item.due_at, Some(due));
        }
    }

    #[test]
    fn repeat_boundaries_and_offset_time() {
        let mut db = database();
        for (rule, expected) in [
            ("daily", "2028-02-01"),
            ("每周", "2028-02-07"),
            ("monthly", "2028-02-29"),
        ] {
            let item = add(&mut db, &format!("2028-01-31 09:00 {rule} Review"), None).unwrap();
            assert_eq!(item["repeat_next_due_date"], expected);
        }
        assert_eq!(
            parse(&db, "2026-01-01T08:00:00+08:00 Review").unwrap()["due_at"],
            1767225600000_i64
        );
    }

    #[test]
    fn failed_update_rolls_back_insert() {
        let mut db = database();
        db.execute_batch(
            "CREATE TRIGGER reject_priority BEFORE UPDATE OF priority ON todos
            BEGIN SELECT RAISE(ABORT, 'forced failure'); END;",
        )
        .unwrap();
        assert!(add(&mut db, "! 明天 开会", None)
            .unwrap_err()
            .contains("forced failure"));
        assert!(add(&mut db, "  ", None).is_err());
        assert!(todos::list_todos_from_connection(&db).unwrap().is_empty());
    }
}
