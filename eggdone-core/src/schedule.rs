use chrono::{DateTime, Datelike, Days, Local, Months, NaiveDate, TimeZone, Timelike};

pub fn local_date_from_timestamp(timestamp: i64) -> Result<String, String> {
    Ok(local_datetime(timestamp)?.date_naive().to_string())
}

pub fn timestamp_for_local_date(date: &str, source_timestamp: Option<i64>) -> Result<i64, String> {
    let date = parse_date(date)?;
    let (hour, minute) = match source_timestamp {
        Some(timestamp) => {
            let local = local_datetime(timestamp)?;
            if local.date_naive() == date {
                // An unchanged date can refer to the second occurrence of a repeated hour.
                return Ok(timestamp);
            }
            (local.hour(), local.minute())
        }
        None => (18, 0),
    };
    let wall_time = date.and_hms_opt(hour, minute, 0).ok_or("到期时间无效")?;
    // Match quick input: choose the first occurrence at a fold, reject a DST gap.
    Local
        .from_local_datetime(&wall_time)
        .earliest()
        .map(|local| local.timestamp_millis())
        .ok_or_else(|| "该日期的本地到期时间不存在".to_string())
}

fn local_datetime(timestamp: i64) -> Result<DateTime<Local>, String> {
    Local
        .timestamp_millis_opt(timestamp)
        .single()
        .filter(|value| (1..=9999).contains(&value.year()))
        .ok_or_else(|| "到期时间无效".to_string())
}

pub fn parse_date(value: &str) -> Result<NaiveDate, String> {
    let date = value
        .parse::<NaiveDate>()
        .map_err(|_| "日期格式应为 YYYY-MM-DD")?;
    if !(1..=9999).contains(&date.year()) || date.to_string() != value {
        return Err("日期格式应为 YYYY-MM-DD".to_string());
    }
    Ok(date)
}

pub(crate) fn next_repeat_due_date(date: &str, rule: &str) -> Result<String, String> {
    let date = parse_date(date)?;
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
    Ok(next
        .filter(|d| d.year() <= 9999)
        .ok_or("重复日期超出范围")?
        .to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_non_calendar_dates_and_non_canonical_forms() {
        for date in [
            "0000-01-01",
            "2026-2-01",
            "2026-02-29",
            "2026-01- 1",
            "+026-01-01",
        ] {
            assert!(timestamp_for_local_date(date, None).is_err(), "{date}");
        }
        assert!(local_date_from_timestamp(i64::MAX).is_err());
    }

    #[test]
    fn local_wall_time_is_resolved_on_each_target_date_in_a_worker() {
        std::thread::spawn(|| {
            let winter = Local
                .with_ymd_and_hms(2026, 1, 12, 9, 15, 0)
                .single()
                .unwrap();
            let summer = Local
                .with_ymd_and_hms(2026, 7, 12, 9, 15, 0)
                .single()
                .unwrap();
            let actual =
                timestamp_for_local_date("2026-07-12", Some(winter.timestamp_millis())).unwrap();
            assert_eq!(actual, summer.timestamp_millis());
            assert_eq!(local_date_from_timestamp(actual).unwrap(), "2026-07-12");
        })
        .join()
        .unwrap();
    }

    #[test]
    fn uses_default_evening_time_without_a_source() {
        let timestamp = timestamp_for_local_date("2026-06-10", None).unwrap();
        let local = local_datetime(timestamp).unwrap();

        assert_eq!(local_date_from_timestamp(timestamp).unwrap(), "2026-06-10");
        assert_eq!(local.hour(), 18);
        assert_eq!(local.minute(), 0);
    }

    #[test]
    fn preserves_source_hour_and_minute() {
        let source = Local
            .with_ymd_and_hms(2026, 6, 10, 21, 30, 0)
            .single()
            .unwrap()
            .timestamp_millis();
        let next = timestamp_for_local_date("2026-06-11", Some(source)).unwrap();
        let local = local_datetime(next).unwrap();

        assert_eq!(local_date_from_timestamp(next).unwrap(), "2026-06-11");
        assert_eq!(local.hour(), 21);
        assert_eq!(local.minute(), 30);
    }
}
