"""Pure business logic for Garam Pani Queue (no AWS/boto3 calls)."""

from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

IST = timezone(timedelta(hours=5, minutes=30))

DEFAULT_GEYSERS = [
    {"id": "geyser-a", "name": "Geyser A - Ground"},
    {"id": "geyser-b", "name": "Geyser B - 1st Floor"},
    {"id": "geyser-c", "name": "Geyser C - 2nd Floor"},
]

SLOT_MINUTES = 15
GRACE_SECONDS = 600
HEAT_MINUTES = 10
STAY_HOT_MINUTES = 20
PRIME_START = "06:30"
PRIME_END = "09:00"
BOOKABLE_WINDOWS = (("06:00", "10:00"), ("18:00", "21:00"))

MAX_SLOTS_PER_DAY = 2
MAX_PRIME_PER_DAY = 1
MAX_PRIME_PASSES_7D = 3
FREE_CANCEL_MINUTES = 30
STRIKE_WINDOW_DAYS = 7
THANDA_MODE_STRIKE_THRESHOLD = 2
THANDA_MODE_HOURS = 48


def utc_now() -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0)


def to_utc_iso(dt: datetime) -> str:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    else:
        dt = dt.astimezone(timezone.utc)
    return dt.replace(microsecond=0).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(value: Optional[str]) -> Optional[datetime]:
    if not value:
        return None
    s = value.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    dt = datetime.fromisoformat(s)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def ist_date_str(now_utc: datetime) -> str:
    return now_utc.astimezone(IST).strftime("%Y-%m-%d")


def ist_tomorrow_str(now_utc: datetime) -> str:
    return (now_utc.astimezone(IST).date() + timedelta(days=1)).strftime("%Y-%m-%d")


def is_valid_booking_date(date_str: str, now_utc: datetime) -> bool:
    return date_str in (ist_date_str(now_utc), ist_tomorrow_str(now_utc))


def normalize_hhmm(hhmm: str) -> str:
    clean = hhmm.replace(":", "").strip()
    if len(clean) != 4 or not clean.isdigit():
        return ""
    return clean


def hhmm_to_colon(hhmm: str) -> str:
    clean = normalize_hhmm(hhmm)
    return f"{clean[:2]}:{clean[2:]}" if clean else ""


def format_hhmm_display(hhmm: str) -> str:
    clean = normalize_hhmm(hhmm)
    if not clean:
        return hhmm
    hour = int(clean[:2])
    minute = int(clean[2:])
    suffix = "AM" if hour < 12 else "PM"
    hour12 = hour % 12
    if hour12 == 0:
        hour12 = 12
    return f"{hour12}:{minute:02d} {suffix}"


def format_ist_datetime(dt_utc: datetime) -> str:
    dt_ist = dt_utc.astimezone(IST)
    return dt_ist.strftime("%d %b, %-I:%M %p IST")


def is_prime_slot(
    hhmm: str,
    prime_start: str = PRIME_START,
    prime_end: str = PRIME_END,
) -> bool:
    colon = hhmm_to_colon(hhmm)
    if not colon:
        return False
    return prime_start <= colon < prime_end


def generate_slots_for_date(
    slot_minutes: int = SLOT_MINUTES,
    prime_start: str = PRIME_START,
    prime_end: str = PRIME_END,
) -> List[Dict[str, Any]]:
    slots: List[Dict[str, Any]] = []
    for win_idx, (start_str, end_str) in enumerate(BOOKABLE_WINDOWS):
        sh, sm = map(int, start_str.split(":"))
        eh, em = map(int, end_str.split(":"))
        cur = sh * 60 + sm
        end = eh * 60 + em
        period = "morning" if win_idx == 0 else "evening"
        while cur < end:
            h, m = divmod(cur, 60)
            hhmm = f"{h:02d}{m:02d}"
            time_ist = f"{h:02d}:{m:02d}"
            slots.append(
                {
                    "hhmm": hhmm,
                    "time_ist": time_ist,
                    "display_ist": format_hhmm_display(hhmm),
                    "period": period,
                    "is_prime": prime_start <= time_ist < prime_end,
                }
            )
            cur += slot_minutes
    return slots


def is_valid_slot_hhmm(hhmm: str, slot_minutes: int = SLOT_MINUTES) -> bool:
    clean = normalize_hhmm(hhmm)
    valid = {s["hhmm"] for s in generate_slots_for_date(slot_minutes=slot_minutes)}
    return clean in valid


def slot_datetimes_utc(
    date_str: str,
    hhmm: str,
    slot_minutes: int = SLOT_MINUTES,
) -> Tuple[datetime, datetime]:
    clean = normalize_hhmm(hhmm)
    year, month, day = map(int, date_str.split("-"))
    hour = int(clean[:2])
    minute = int(clean[2:])
    start_ist = datetime(year, month, day, hour, minute, tzinfo=IST)
    end_ist = start_ist + timedelta(minutes=slot_minutes)
    return start_ist.astimezone(timezone.utc), end_ist.astimezone(timezone.utc)


def _booking_date(booking: Dict[str, Any]) -> Optional[datetime.date]:
    d = booking.get("date")
    if not d:
        return None
    try:
        return datetime.strptime(d, "%Y-%m-%d").date()
    except ValueError:
        return None


def compute_user_quota(
    user: Dict[str, Any],
    user_bookings: List[Dict[str, Any]],
    target_date_str: str,
    now_utc: datetime,
    prime_start: str = PRIME_START,
    prime_end: str = PRIME_END,
) -> Dict[str, Any]:
    target_date = datetime.strptime(target_date_str, "%Y-%m-%d").date()
    window_start = target_date - timedelta(days=6)
    strike_cutoff = now_utc - timedelta(days=STRIKE_WINDOW_DAYS)

    slots_used_on_date = 0
    prime_used_on_date = 0
    prime_passes_used = 0
    strikes_7d = 0

    counted_statuses = {"BOOKED", "CHECKED_IN", "DONE"}

    for b in user_bookings:
        status = b.get("status", "")
        b_date_str = b.get("date", "")
        b_hhmm = normalize_hhmm(b.get("hhmm", ""))
        b_date = _booking_date(b)

        if status in counted_statuses and b_date is not None:
            if b_date_str == target_date_str:
                slots_used_on_date += 1
                if is_prime_slot(b_hhmm, prime_start, prime_end):
                    prime_used_on_date += 1
            if window_start <= b_date <= target_date:
                if is_prime_slot(b_hhmm, prime_start, prime_end):
                    prime_passes_used += 1

        if b.get("strike"):
            strike_dt = parse_iso(b.get("strike_at")) or parse_iso(b.get("updated_at"))
            if strike_dt is not None:
                if strike_dt >= strike_cutoff:
                    strikes_7d += 1
            elif b_date is not None and b_date >= strike_cutoff.astimezone(IST).date():
                strikes_7d += 1

    thanda_until_iso = user.get("thanda_mode_until")
    thanda_until_dt = parse_iso(thanda_until_iso)
    in_thanda_mode = bool(thanda_until_dt and now_utc < thanda_until_dt)
    if not in_thanda_mode:
        thanda_until_iso = None

    return {
        "slots_used_today": slots_used_on_date,
        "slots_max_today": MAX_SLOTS_PER_DAY,
        "prime_used_on_date": prime_used_on_date,
        "prime_max_per_day": MAX_PRIME_PER_DAY,
        "prime_passes_used": prime_passes_used,
        "prime_passes_left": max(0, MAX_PRIME_PASSES_7D - prime_passes_used),
        "prime_passes_max": MAX_PRIME_PASSES_7D,
        "strikes_7d": strikes_7d,
        "thanda_mode_until": thanda_until_iso,
        "in_thanda_mode": in_thanda_mode,
    }


def check_booking_eligibility(
    user: Dict[str, Any],
    user_bookings: List[Dict[str, Any]],
    target_date_str: str,
    hhmm: str,
    now_utc: datetime,
    prime_start: str = PRIME_START,
    prime_end: str = PRIME_END,
) -> Tuple[bool, Optional[str]]:
    clean_hhmm = normalize_hhmm(hhmm)
    for b in user_bookings:
        if (
            b.get("date") == target_date_str
            and normalize_hhmm(b.get("hhmm", "")) == clean_hhmm
            and b.get("status") in ("BOOKED", "CHECKED_IN")
        ):
            return (
                False,
                "Ek saath do geyser? Bhai tu octopus nahi hai! You already have a slot at this time.",
            )

    quota = compute_user_quota(
        user=user,
        user_bookings=user_bookings,
        target_date_str=target_date_str,
        now_utc=now_utc,
        prime_start=prime_start,
        prime_end=prime_end,
    )

    if quota["slots_used_today"] >= MAX_SLOTS_PER_DAY:
        return (
            False,
            "Bas kar bhai, max 2 slots per day! Baaki hostel ko bhi garam pani milne de.",
        )

    if is_prime_slot(clean_hhmm, prime_start, prime_end):
        if quota["in_thanda_mode"]:
            until_dt = parse_iso(quota["thanda_mode_until"])
            until_str = format_ist_datetime(until_dt) if until_dt else "48h"
            return (
                False,
                f"Thanda Mode ON! 2 strikes in 7 days = no prime slots until {until_str}. Non-prime slots are open!",
            )
        if quota["prime_used_on_date"] >= MAX_PRIME_PER_DAY:
            return (
                False,
                "Greedy alert! Max 1 prime slot (6:30-9:00 AM) per day. Pick a non-prime slot!",
            )
        if quota["prime_passes_used"] >= MAX_PRIME_PASSES_7D:
            return (
                False,
                "All 3 Prime Passes used in the last 7 days! Save some peak garam pani for the squad.",
            )

    return True, None


def is_late_cancel(slot_start_utc: datetime, now_utc: datetime) -> bool:
    return (slot_start_utc - now_utc) < timedelta(minutes=FREE_CANCEL_MINUTES)


def compute_thanda_mode_until(
    user_bookings: List[Dict[str, Any]],
    new_strike_utc: datetime,
    current_thanda_until_iso: Optional[str] = None,
) -> Optional[str]:
    strike_cutoff = new_strike_utc - timedelta(days=STRIKE_WINDOW_DAYS)
    strikes = 1  # Include the strike being applied right now.
    for b in user_bookings:
        if not b.get("strike"):
            continue
        strike_dt = parse_iso(b.get("strike_at")) or parse_iso(b.get("updated_at"))
        if strike_dt is not None and strike_dt >= strike_cutoff:
            strikes += 1

    if strikes < THANDA_MODE_STRIKE_THRESHOLD:
        return current_thanda_until_iso

    candidate_until = new_strike_utc + timedelta(hours=THANDA_MODE_HOURS)
    existing_dt = parse_iso(current_thanda_until_iso)
    if existing_dt and existing_dt > candidate_until:
        return to_utc_iso(existing_dt)
    return to_utc_iso(candidate_until)


def select_waitlist_winner(
    waitlist_entries: List[Dict[str, Any]],
    users_by_uid: Dict[str, Dict[str, Any]],
    bookings_by_uid: Dict[str, List[Dict[str, Any]]],
    target_date_str: str,
    hhmm: str,
    now_utc: datetime,
    prime_start: str = PRIME_START,
    prime_end: str = PRIME_END,
) -> Optional[Dict[str, Any]]:
    eligible: List[Tuple[int, str, Dict[str, Any]]] = []
    for entry in waitlist_entries:
        uid = entry.get("uid")
        if not uid:
            continue
        user = users_by_uid.get(uid)
        if not user:
            continue
        user_bookings = bookings_by_uid.get(uid, [])
        allowed, _ = check_booking_eligibility(
            user=user,
            user_bookings=user_bookings,
            target_date_str=target_date_str,
            hhmm=hhmm,
            now_utc=now_utc,
            prime_start=prime_start,
            prime_end=prime_end,
        )
        if not allowed:
            continue
        quota = compute_user_quota(
            user=user,
            user_bookings=user_bookings,
            target_date_str=target_date_str,
            now_utc=now_utc,
            prime_start=prime_start,
            prime_end=prime_end,
        )
        joined_at = entry.get("joined_at", "")
        eligible.append((quota["prime_passes_used"], joined_at, entry))

    if not eligible:
        return None
    eligible.sort(key=lambda item: (item[0], item[1]))
    return eligible[0][2]


def _booking_summary(b: Dict[str, Any]) -> Dict[str, Any]:
    hhmm = normalize_hhmm(b.get("hhmm", ""))
    return {
        "booking_id": b.get("booking_id"),
        "booking_sk": b.get("SK"),
        "uid": b.get("uid"),
        "user_name": b.get("user_name"),
        "room": b.get("room"),
        "date": b.get("date"),
        "hhmm": hhmm,
        "display_ist": format_hhmm_display(hhmm),
        "slot_start": b.get("slot_start"),
        "slot_end": b.get("slot_end"),
        "grace_until": b.get("grace_until"),
        "status": b.get("status"),
    }


def compute_geyser_status(
    geyser: Dict[str, Any],
    bookings_for_geyser: List[Dict[str, Any]],
    now_utc: datetime,
    heat_minutes: int = HEAT_MINUTES,
    stay_hot_minutes: int = STAY_HOT_MINUTES,
    upcoming_bookings_for_queue: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    active_checked_in: Optional[Tuple[datetime, Dict[str, Any]]] = None
    for b in bookings_for_geyser:
        if b.get("status") != "CHECKED_IN":
            continue
        checked_in_dt = parse_iso(b.get("checked_in_at"))
        slot_end_dt = parse_iso(b.get("slot_end"))
        if not checked_in_dt:
            continue
        stale_cutoff = max(
            slot_end_dt or checked_in_dt,
            checked_in_dt + timedelta(minutes=heat_minutes),
        ) + timedelta(minutes=stay_hot_minutes)
        if now_utc <= stale_cutoff:
            if active_checked_in is None or checked_in_dt > active_checked_in[0]:
                active_checked_in = (checked_in_dt, b)

    recent_done: Optional[Tuple[datetime, Dict[str, Any]]] = None
    for b in bookings_for_geyser:
        if b.get("status") != "DONE":
            continue
        done_dt = parse_iso(b.get("done_at"))
        if not done_dt:
            continue
        elapsed = (now_utc - done_dt).total_seconds()
        if 0 <= elapsed < stay_hot_minutes * 60:
            if recent_done is None or done_dt > recent_done[0]:
                recent_done = (done_dt, b)

    queue_source = (
        upcoming_bookings_for_queue
        if upcoming_bookings_for_queue is not None
        else bookings_for_geyser
    )
    upcoming_booked: List[Tuple[datetime, Dict[str, Any]]] = []
    for b in queue_source:
        if b.get("status") != "BOOKED":
            continue
        grace_dt = parse_iso(b.get("grace_until"))
        start_dt = parse_iso(b.get("slot_start"))
        if not start_dt:
            continue
        if grace_dt and grace_dt <= now_utc:
            continue
        upcoming_booked.append((start_dt, b))
    upcoming_booked.sort(key=lambda pair: pair[0])

    status = "COLD"
    ready_at_iso: Optional[str] = None
    hot_until_iso: Optional[str] = None
    current_booking: Optional[Dict[str, Any]] = None

    if active_checked_in is not None:
        checked_in_dt, b = active_checked_in
        current_booking = _booking_summary(b)
        slot_start_dt = parse_iso(b.get("slot_start")) or checked_in_dt
        hot_handoff = bool(b.get("hot_handoff"))
        ready_dt = checked_in_dt + timedelta(minutes=heat_minutes)

        if not hot_handoff and now_utc < ready_dt:
            status = "HEATING"
            ready_at_iso = to_utc_iso(ready_dt)
        elif now_utc < slot_start_dt:
            status = "HOT"
        else:
            status = "IN_USE"
    elif recent_done is not None:
        done_dt, _ = recent_done
        status = "STAYING_HOT"
        hot_until_iso = to_utc_iso(done_dt + timedelta(minutes=stay_hot_minutes))

    next_booking = _booking_summary(upcoming_booked[0][1]) if upcoming_booked else None

    return {
        "id": geyser["id"],
        "name": geyser["name"],
        "status": status,
        "ready_at": ready_at_iso,
        "hot_until": hot_until_iso,
        "current_booking": current_booking,
        "next_booking": next_booking,
        "queue_length": len(upcoming_booked),
    }


def compute_leaderboards(users: List[Dict[str, Any]]) -> Dict[str, List[Dict[str, Any]]]:
    normalized = [
        {
            "uid": u.get("uid"),
            "name": u.get("name", "Unknown"),
            "room": u.get("room", "-"),
            "score": int(u.get("score", 0)),
            "no_shows": int(u.get("no_shows", 0)),
        }
        for u in users
    ]

    garam_gang = sorted(
        normalized,
        key=lambda u: (-u["score"], u["no_shows"], u["name"].lower()),
    )[:5]

    thanda_club = sorted(
        [u for u in normalized if u["no_shows"] > 0],
        key=lambda u: (-u["no_shows"], u["score"], u["name"].lower()),
    )[:5]

    return {
        "garam_gang": garam_gang,
        "thanda_club": thanda_club,
    }
