"""API Gateway HTTP API v2 router Lambda for Garam Pani Queue."""

import base64
import hmac
import json
import os
import secrets
import uuid
from datetime import timedelta
from decimal import Decimal
from typing import Any, Dict, List, Optional, Tuple

from boto3.dynamodb.conditions import Key
from botocore.exceptions import ClientError

import rules
import workflow

JOIN_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Content-Type": "application/json",
}


class DecimalEncoder(json.JSONEncoder):
    def default(self, obj: Any) -> Any:
        if isinstance(obj, Decimal):
            return int(obj) if obj % 1 == 0 else float(obj)
        return super().default(obj)


def _json_response(status_code: int, payload: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "statusCode": status_code,
        "headers": CORS_HEADERS,
        "body": json.dumps(payload, cls=DecimalEncoder),
    }


def _error(status_code: int, message: str) -> Dict[str, Any]:
    return _json_response(
        status_code,
        {"error": message, "server_now": rules.to_utc_iso(rules.utc_now())},
    )


def _parse_body(event: Dict[str, Any]) -> Dict[str, Any]:
    raw = event.get("body")
    if not raw:
        return {}
    if event.get("isBase64Encoded"):
        raw = base64.b64decode(raw).decode("utf-8")
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except json.JSONDecodeError:
        return {}


def _generate_join_code(length: int = 6) -> str:
    return "".join(secrets.choice(JOIN_CODE_ALPHABET) for _ in range(length))


def _authenticate(table, event: Dict[str, Any]) -> Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]], Optional[Dict[str, Any]]]:
    headers = {k.lower(): v for k, v in (event.get("headers") or {}).items()}
    auth = headers.get("authorization", "")
    if not auth.lower().startswith("bearer "):
        return None, None, _error(401, "Missing Bearer token. Please join a hostel first!")
    token = auth[7:].strip()
    parts = token.split(".")
    if len(parts) != 3:
        return None, None, _error(401, "Invalid session token. Please re-join your hostel.")

    hostel_id, uid, _ = parts
    user_resp = table.get_item(Key={"PK": f"HOSTEL#{hostel_id}", "SK": f"USER#{uid}"})
    user = user_resp.get("Item")
    if not user or not hmac.compare_digest(str(user.get("token", "")), token):
        return None, None, _error(401, "Session expired or invalid. Please re-join your hostel.")

    meta_resp = table.get_item(Key={"PK": f"HOSTEL#{hostel_id}", "SK": "META"})
    hostel = meta_resp.get("Item")
    if not hostel:
        return None, None, _error(404, "Hostel not found.")

    return hostel, user, None


def _geyser_map(hostel: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    geysers = hostel.get("geysers") or rules.DEFAULT_GEYSERS
    return {g["id"]: g for g in geysers}


def _effective_grace_seconds(hostel: Dict[str, Any]) -> int:
    if hostel.get("demo"):
        return int(os.environ.get("DEMO_GRACE_SECONDS", 45))
    return int(hostel.get("grace_seconds", rules.GRACE_SECONDS))


def handle_create_hostel(table, body: Dict[str, Any]) -> Dict[str, Any]:
    name = str(body.get("name", "")).strip()
    if len(name) < 2 or len(name) > 60:
        return _error(400, "Hostel name should be 2-60 characters (e.g. 'Hostel 4 - Himgiri').")

    custom_geysers = body.get("geysers")
    geysers = rules.DEFAULT_GEYSERS
    if isinstance(custom_geysers, list) and custom_geysers:
        cleaned = []
        for idx, g in enumerate(custom_geysers[:6]):
            if isinstance(g, dict) and g.get("name"):
                gid = str(g.get("id") or f"geyser-{idx + 1}").strip().lower()
                cleaned.append({"id": gid, "name": str(g["name"]).strip()[:50]})
        if cleaned:
            geysers = cleaned

    hostel_id = uuid.uuid4().hex[:10]
    now = rules.utc_now()
    now_iso = rules.to_utc_iso(now)

    join_code = None
    for _ in range(5):
        candidate = _generate_join_code()
        try:
            table.put_item(
                Item={
                    "PK": f"CODE#{candidate}",
                    "SK": "META",
                    "hostel_id": hostel_id,
                    "created_at": now_iso,
                },
                ConditionExpression="attribute_not_exists(PK)",
            )
            join_code = candidate
            break
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") != "ConditionalCheckFailedException":
                raise

    if not join_code:
        return _error(500, "Could not generate a unique join code. Please try again.")

    meta_item = {
        "PK": f"HOSTEL#{hostel_id}",
        "SK": "META",
        "hostel_id": hostel_id,
        "name": name,
        "join_code": join_code,
        "geysers": geysers,
        "slot_minutes": rules.SLOT_MINUTES,
        "grace_seconds": rules.GRACE_SECONDS,
        "heat_minutes": rules.HEAT_MINUTES,
        "stay_hot_minutes": rules.STAY_HOT_MINUTES,
        "prime_start": rules.PRIME_START,
        "prime_end": rules.PRIME_END,
        "demo": False,
        "created_at": now_iso,
    }
    table.put_item(Item=meta_item)
    workflow.log_event(
        table,
        hostel_id,
        f"{name} queue opened! Winter is here — book smart, no hogging!",
        event_type="system",
        now_utc=now,
    )

    return _json_response(
        201,
        {
            "hostel_id": hostel_id,
            "name": name,
            "join_code": join_code,
            "geysers": geysers,
            "server_now": now_iso,
        },
    )


def handle_join_hostel(table, body: Dict[str, Any]) -> Dict[str, Any]:
    join_code = str(body.get("join_code", "")).strip().upper()
    name = str(body.get("name", "")).strip()
    room = str(body.get("room", "")).strip()

    if len(join_code) != 6:
        return _error(400, "Enter a valid 6-character hostel join code.")
    if len(name) < 1 or len(name) > 40:
        return _error(400, "Please enter your name (1-40 chars).")
    if len(room) < 1 or len(room) > 20:
        return _error(400, "Please enter your room number.")

    code_resp = table.get_item(Key={"PK": f"CODE#{join_code}", "SK": "META"})
    code_item = code_resp.get("Item")
    if not code_item:
        return _error(404, f"No hostel found for code '{join_code}'. Double-check with your wingie!")

    hostel_id = code_item["hostel_id"]
    meta_resp = table.get_item(Key={"PK": f"HOSTEL#{hostel_id}", "SK": "META"})
    hostel = meta_resp.get("Item")
    if not hostel:
        return _error(404, "Hostel record missing.")

    uid = f"u-{uuid.uuid4().hex[:10]}"
    secret = secrets.token_hex(16)
    token = f"{hostel_id}.{uid}.{secret}"
    now = rules.utc_now()
    now_iso = rules.to_utc_iso(now)

    user_item = {
        "PK": f"HOSTEL#{hostel_id}",
        "SK": f"USER#{uid}",
        "uid": uid,
        "hostel_id": hostel_id,
        "name": name,
        "room": room,
        "token": token,
        "score": 0,
        "no_shows": 0,
        "created_at": now_iso,
    }
    table.put_item(Item=user_item)
    workflow.log_event(
        table,
        hostel_id,
        f"{name} (Room {room}) joined the Garam Pani Queue!",
        event_type="join",
        now_utc=now,
    )

    return _json_response(
        201,
        {
            "token": token,
            "user": {
                "uid": uid,
                "name": name,
                "room": room,
                "hostel_id": hostel_id,
                "score": 0,
                "no_shows": 0,
            },
            "hostel": {
                "hostel_id": hostel_id,
                "name": hostel["name"],
                "join_code": hostel["join_code"],
                "geysers": hostel.get("geysers", rules.DEFAULT_GEYSERS),
            },
            "server_now": now_iso,
        },
    )


def _query_prefix(table, hostel_id: str, prefix: str, limit: Optional[int] = None, reverse: bool = False) -> List[Dict[str, Any]]:
    kwargs: Dict[str, Any] = {
        "KeyConditionExpression": Key("PK").eq(f"HOSTEL#{hostel_id}") & Key("SK").begins_with(prefix),
        "ScanIndexForward": not reverse,
    }
    if limit is not None:
        kwargs["Limit"] = limit
    items: List[Dict[str, Any]] = []
    while True:
        resp = table.query(**kwargs)
        items.extend(resp.get("Items", []))
        if limit is not None or "LastEvaluatedKey" not in resp:
            break
        kwargs["ExclusiveStartKey"] = resp["LastEvaluatedKey"]
    return items[:limit] if limit is not None else items


def handle_get_board(table, hostel: Dict[str, Any], user: Dict[str, Any], query: Dict[str, Any]) -> Dict[str, Any]:
    now = rules.utc_now()
    today_ist = rules.ist_date_str(now)
    tomorrow_ist = rules.ist_tomorrow_str(now)
    selected_date = (query.get("date") or today_ist).strip()
    if selected_date not in (today_ist, tomorrow_ist):
        return _error(400, f"You can only view today ({today_ist}) or tomorrow ({tomorrow_ist}).")

    hostel_id = hostel["hostel_id"]
    uid = user["uid"]

    all_users = _query_prefix(table, hostel_id, "USER#")
    day_bookings = _query_prefix(table, hostel_id, f"BOOK#{selected_date}#")
    today_bookings = day_bookings if selected_date == today_ist else _query_prefix(table, hostel_id, f"BOOK#{today_ist}#")
    day_waitlists = _query_prefix(table, hostel_id, f"WAIT#{selected_date}#")
    events = _query_prefix(table, hostel_id, "EVENT#", limit=15, reverse=True)
    my_bookings_7d = workflow.fetch_user_bookings_7d(table, hostel_id, uid, now)

    geysers_cfg = hostel.get("geysers") or rules.DEFAULT_GEYSERS
    slot_minutes = int(hostel.get("slot_minutes", rules.SLOT_MINUTES))
    heat_minutes = int(hostel.get("heat_minutes", rules.HEAT_MINUTES))
    stay_hot_minutes = int(hostel.get("stay_hot_minutes", rules.STAY_HOT_MINUTES))
    prime_start = hostel.get("prime_start", rules.PRIME_START)
    prime_end = hostel.get("prime_end", rules.PRIME_END)

    today_by_geyser: Dict[str, List[Dict[str, Any]]] = {g["id"]: [] for g in geysers_cfg}
    for b in today_bookings:
        today_by_geyser.setdefault(b.get("geyser_id", ""), []).append(b)

    day_by_geyser: Dict[str, List[Dict[str, Any]]] = {g["id"]: [] for g in geysers_cfg}
    booking_by_slot: Dict[Tuple[str, str], Dict[str, Any]] = {}
    for b in day_bookings:
        gid = b.get("geyser_id", "")
        day_by_geyser.setdefault(gid, []).append(b)
        booking_by_slot[(gid, rules.normalize_hhmm(b.get("hhmm", "")))] = b

    geysers_status = [
        rules.compute_geyser_status(
            geyser=g,
            bookings_for_geyser=today_by_geyser.get(g["id"], []),
            now_utc=now,
            heat_minutes=heat_minutes,
            stay_hot_minutes=stay_hot_minutes,
            upcoming_bookings_for_queue=day_by_geyser.get(g["id"], []),
        )
        for g in geysers_cfg
    ]

    waitlist_by_slot: Dict[Tuple[str, str], List[Dict[str, Any]]] = {}
    for w in day_waitlists:
        key = (w.get("geyser_id", ""), rules.normalize_hhmm(w.get("hhmm", "")))
        waitlist_by_slot.setdefault(key, []).append(w)
    for entries in waitlist_by_slot.values():
        entries.sort(key=lambda e: e.get("joined_at", ""))

    slot_templates = rules.generate_slots_for_date(
        slot_minutes=slot_minutes,
        prime_start=prime_start,
        prime_end=prime_end,
    )
    eff_grace = _effective_grace_seconds(hostel)

    slots: List[Dict[str, Any]] = []
    for g in geysers_cfg:
        gid = g["id"]
        for tmpl in slot_templates:
            hhmm = tmpl["hhmm"]
            start_dt, end_dt = rules.slot_datetimes_utc(selected_date, hhmm, slot_minutes)
            default_grace_dt = start_dt + timedelta(seconds=eff_grace)
            b = booking_by_slot.get((gid, hhmm))
            wl = waitlist_by_slot.get((gid, hhmm), [])
            wl_pos = next((idx + 1 for idx, w in enumerate(wl) if w.get("uid") == uid), None)

            if b is None:
                state = "free"
                booking_info = None
            elif b.get("uid") == uid:
                state = "mine"
                booking_info = {
                    "booking_id": b.get("booking_id"),
                    "booking_sk": b.get("SK"),
                    "uid": b.get("uid"),
                    "user_name": b.get("user_name"),
                    "room": b.get("room"),
                    "status": b.get("status"),
                    "checked_in_at": b.get("checked_in_at"),
                    "done_at": b.get("done_at"),
                    "grace_until": b.get("grace_until"),
                    "checkin_from": b.get("checkin_from"),
                    "hot_handoff": bool(b.get("hot_handoff")),
                    "promoted": bool(b.get("promoted")),
                }
            else:
                state = "taken"
                booking_info = {
                    "booking_id": b.get("booking_id"),
                    "booking_sk": b.get("SK"),
                    "uid": b.get("uid"),
                    "user_name": b.get("user_name"),
                    "room": b.get("room"),
                    "status": b.get("status"),
                    "checked_in_at": b.get("checked_in_at"),
                    "done_at": b.get("done_at"),
                    "grace_until": b.get("grace_until"),
                    "hot_handoff": bool(b.get("hot_handoff")),
                    "promoted": bool(b.get("promoted")),
                }

            slots.append(
                {
                    "geyser_id": gid,
                    "geyser_name": g["name"],
                    "date": selected_date,
                    "hhmm": hhmm,
                    "time_ist": tmpl["time_ist"],
                    "display_ist": tmpl["display_ist"],
                    "period": tmpl["period"],
                    "is_prime": tmpl["is_prime"],
                    "slot_start": rules.to_utc_iso(start_dt),
                    "slot_end": rules.to_utc_iso(end_dt),
                    "is_past": (b is None) and (now >= max(default_grace_dt, end_dt)),
                    "state": state,
                    "booking": booking_info,
                    "waitlist_count": len(wl),
                    "on_waitlist": wl_pos is not None,
                    "waitlist_position": wl_pos,
                }
            )

    geyser_lookup = _geyser_map(hostel)
    my_bookings = []
    for b in my_bookings_7d:
        if b.get("date") not in (today_ist, tomorrow_ist):
            continue
        if b.get("status") not in ("BOOKED", "CHECKED_IN"):
            continue
        gid = b.get("geyser_id", "")
        my_bookings.append(
            {
                "booking_id": b.get("booking_id"),
                "booking_sk": b.get("SK"),
                "geyser_id": gid,
                "geyser_name": geyser_lookup.get(gid, {}).get("name", gid),
                "date": b.get("date"),
                "hhmm": b.get("hhmm"),
                "display_ist": rules.format_hhmm_display(b.get("hhmm", "")),
                "is_prime": rules.is_prime_slot(b.get("hhmm", ""), prime_start, prime_end),
                "slot_start": b.get("slot_start"),
                "slot_end": b.get("slot_end"),
                "checkin_from": b.get("checkin_from"),
                "grace_until": b.get("grace_until"),
                "checked_in_at": b.get("checked_in_at"),
                "hot_handoff": bool(b.get("hot_handoff")),
                "promoted": bool(b.get("promoted")),
                "status": b.get("status"),
            }
        )
    my_bookings.sort(key=lambda item: item.get("slot_start") or "")

    my_quota = rules.compute_user_quota(
        user=user,
        user_bookings=my_bookings_7d,
        target_date_str=selected_date,
        now_utc=now,
        prime_start=prime_start,
        prime_end=prime_end,
    )

    return _json_response(
        200,
        {
            "server_now": rules.to_utc_iso(now),
            "today_ist": today_ist,
            "tomorrow_ist": tomorrow_ist,
            "selected_date": selected_date,
            "hostel": {
                "hostel_id": hostel_id,
                "name": hostel["name"],
                "join_code": hostel["join_code"],
                "geysers": geysers_cfg,
                "slot_minutes": slot_minutes,
                "grace_seconds": int(hostel.get("grace_seconds", rules.GRACE_SECONDS)),
                "effective_grace_seconds": eff_grace,
                "heat_minutes": heat_minutes,
                "stay_hot_minutes": stay_hot_minutes,
                "prime_start": prime_start,
                "prime_end": prime_end,
                "demo": bool(hostel.get("demo")),
            },
            "me": {
                "uid": uid,
                "name": user.get("name"),
                "room": user.get("room"),
                "score": int(user.get("score", 0)),
                "no_shows": int(user.get("no_shows", 0)),
            },
            "my_quota": my_quota,
            "geysers": geysers_status,
            "slots": slots,
            "my_bookings": my_bookings,
            "leaderboards": rules.compute_leaderboards(all_users),
            "events": [
                {
                    "id": e.get("SK"),
                    "type": e.get("type", "info"),
                    "message": e.get("message", ""),
                    "created_at": e.get("created_at"),
                }
                for e in events
            ],
        },
    )


def _pick_demo_free_slot(table, hostel: Dict[str, Any], now_utc) -> Tuple[str, str, str]:
    today_ist = rules.ist_date_str(now_utc)
    tomorrow_ist = rules.ist_tomorrow_str(now_utc)
    geysers = hostel.get("geysers") or rules.DEFAULT_GEYSERS
    templates = rules.generate_slots_for_date()
    for d in (today_ist, tomorrow_ist):
        existing = {
            (b.get("geyser_id"), rules.normalize_hhmm(b.get("hhmm", "")))
            for b in _query_prefix(table, hostel["hostel_id"], f"BOOK#{d}#")
        }
        for tmpl in templates:
            for g in geysers:
                if (g["id"], tmpl["hhmm"]) not in existing:
                    return g["id"], d, tmpl["hhmm"]
    return geysers[0]["id"], tomorrow_ist, "0600"


def handle_book(table, hostel: Dict[str, Any], user: Dict[str, Any], body: Dict[str, Any]) -> Dict[str, Any]:
    now = rules.utc_now()
    hostel_id = hostel["hostel_id"]
    uid = user["uid"]
    near_expiry = bool(body.get("near_expiry")) and bool(hostel.get("demo"))

    geyser_id = str(body.get("geyser_id", "")).strip()
    date_str = str(body.get("date", "")).strip()
    hhmm = rules.normalize_hhmm(str(body.get("hhmm", "")))

    if near_expiry and (not geyser_id or not date_str or not hhmm):
        geyser_id, date_str, hhmm = _pick_demo_free_slot(table, hostel, now)

    gmap = _geyser_map(hostel)
    if geyser_id not in gmap:
        return _error(400, "Unknown geyser selected.")
    if not rules.is_valid_booking_date(date_str, now):
        return _error(400, "You can only book for today or tomorrow (IST).")
    slot_minutes = int(hostel.get("slot_minutes", rules.SLOT_MINUTES))
    if not rules.is_valid_slot_hhmm(hhmm, slot_minutes):
        return _error(400, "Invalid slot time. Bookable hours are 6:00-10:00 AM and 6:00-9:00 PM IST.")

    slot_start_dt, slot_end_dt = rules.slot_datetimes_utc(date_str, hhmm, slot_minutes)
    eff_grace = _effective_grace_seconds(hostel)

    if near_expiry:
        grace_dt = now + timedelta(seconds=eff_grace)
        checkin_from_dt = now - timedelta(seconds=60)
    elif hostel.get("demo"):
        grace_dt = max(slot_start_dt, now) + timedelta(seconds=eff_grace)
        checkin_from_dt = min(slot_start_dt - timedelta(minutes=10), now)
    else:
        grace_dt = slot_start_dt + timedelta(seconds=eff_grace)
        if now >= grace_dt:
            return _error(400, "That slot already froze over! Pick an upcoming slot.")
        checkin_from_dt = slot_start_dt - timedelta(minutes=10)

    user_bookings = workflow.fetch_user_bookings_7d(table, hostel_id, uid, now)
    allowed, reason = rules.check_booking_eligibility(
        user=user,
        user_bookings=user_bookings,
        target_date_str=date_str,
        hhmm=hhmm,
        now_utc=now,
        prime_start=hostel.get("prime_start", rules.PRIME_START),
        prime_end=hostel.get("prime_end", rules.PRIME_END),
    )
    if not allowed:
        return _error(400, reason or "Booking not allowed by fairness rules.")

    booking_id = uuid.uuid4().hex
    booking_sk = f"BOOK#{date_str}#{geyser_id}#{hhmm}"
    now_iso = rules.to_utc_iso(now)
    grace_iso = rules.to_utc_iso(grace_dt)

    booking_item = {
        "PK": f"HOSTEL#{hostel_id}",
        "SK": booking_sk,
        "GSI1PK": f"USER#{hostel_id}#{uid}",
        "GSI1SK": f"BOOK#{date_str}#{geyser_id}#{hhmm}#{booking_id}",
        "booking_id": booking_id,
        "uid": uid,
        "user_name": user.get("name"),
        "room": user.get("room"),
        "geyser_id": geyser_id,
        "date": date_str,
        "hhmm": hhmm,
        "slot_start": rules.to_utc_iso(slot_start_dt),
        "slot_end": rules.to_utc_iso(slot_end_dt),
        "checkin_from": rules.to_utc_iso(checkin_from_dt),
        "grace_until": grace_iso,
        "status": "BOOKED",
        "created_at": now_iso,
        "updated_at": now_iso,
        "ttl": int(now.timestamp()) + 14 * 86400,
    }

    try:
        table.put_item(
            Item=booking_item,
            ConditionExpression="attribute_not_exists(PK)",
        )
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
            return _error(409, "Arre! Someone grabbed that slot half a second faster. Join the waitlist!")
        raise

    workflow.start_booking_timer(hostel_id, booking_sk, booking_id, grace_iso)

    display_time = rules.format_hhmm_display(hhmm)
    geyser_name = gmap[geyser_id]["name"]
    tag = " [DEMO near-expiry]" if near_expiry else ""
    workflow.log_event(
        table,
        hostel_id,
        f"{user.get('name')} (Room {user.get('room')}) booked {geyser_name} at {display_time}{tag}.",
        event_type="book",
        now_utc=now,
    )

    return _json_response(
        201,
        {
            "booking": {
                "booking_id": booking_id,
                "booking_sk": booking_sk,
                "geyser_id": geyser_id,
                "date": date_str,
                "hhmm": hhmm,
                "display_ist": display_time,
                "grace_until": grace_iso,
                "status": "BOOKED",
            },
            "server_now": now_iso,
        },
    )


def _resolve_booking_sk(body: Dict[str, Any]) -> Optional[str]:
    if body.get("booking_sk"):
        return str(body["booking_sk"]).strip()
    geyser_id = str(body.get("geyser_id", "")).strip()
    date_str = str(body.get("date", "")).strip()
    hhmm = rules.normalize_hhmm(str(body.get("hhmm", "")))
    if geyser_id and date_str and hhmm:
        return f"BOOK#{date_str}#{geyser_id}#{hhmm}"
    return None


def handle_cancel(table, hostel: Dict[str, Any], user: Dict[str, Any], body: Dict[str, Any]) -> Dict[str, Any]:
    booking_sk = _resolve_booking_sk(body)
    if not booking_sk:
        return _error(400, "Specify booking_sk or (geyser_id, date, hhmm).")

    hostel_id = hostel["hostel_id"]
    uid = user["uid"]
    resp = table.get_item(Key={"PK": f"HOSTEL#{hostel_id}", "SK": booking_sk})
    booking = resp.get("Item")
    if not booking:
        return _error(404, "Booking not found (maybe already cancelled or expired).")
    if booking.get("uid") != uid:
        return _error(403, "Hands off! You can only cancel your own booking.")
    if booking.get("status") != "BOOKED":
        return _error(400, f"Cannot cancel a booking in status '{booking.get('status')}'.")

    now = rules.utc_now()
    slot_start_dt = rules.parse_iso(booking.get("slot_start")) or now
    strike = rules.is_late_cancel(slot_start_dt, now)

    new_thanda_until = None
    if strike:
        user_bookings = workflow.fetch_user_bookings_7d(table, hostel_id, uid, now)
        new_thanda_until = rules.compute_thanda_mode_until(
            user_bookings=user_bookings,
            new_strike_utc=now,
            current_thanda_until_iso=user.get("thanda_mode_until"),
        )

    released = workflow.archive_and_release_booking(
        table=table,
        hostel_id=hostel_id,
        booking=booking,
        new_status="CANCELLED",
        strike=strike,
        score_delta=0,
        no_show_delta=0,
        new_thanda_until=new_thanda_until,
        now_utc=now,
    )
    if not released:
        return _error(409, "Booking state changed while cancelling. Refreshing board.")

    promoted = workflow.promote_waitlist_for_slot(
        table=table,
        hostel=hostel,
        date_str=booking["date"],
        geyser_id=booking["geyser_id"],
        hhmm=booking["hhmm"],
        now_utc=now,
    )

    display_time = rules.format_hhmm_display(booking["hhmm"])
    geyser_name = _geyser_map(hostel).get(booking["geyser_id"], {}).get("name", booking["geyser_id"])
    strike_note = " (late cancel = 1 strike!)" if strike else " (free cancel)"
    if promoted:
        event_msg = (
            f"{user.get('name')} cancelled {display_time} on {geyser_name}{strike_note}. "
            f"{promoted.get('user_name')} moves up from the waitlist!"
        )
    else:
        event_msg = f"{user.get('name')} freed {display_time} on {geyser_name}{strike_note}."
    workflow.log_event(table, hostel_id, event_msg, event_type="cancel", now_utc=now)

    reply_msg = (
        "Late cancel (<30m before slot) — 1 strike added! Careful, 2 strikes = Thanda Mode."
        if strike
        else "Cancelled free & clear! Good karma saved."
    )
    return _json_response(
        200,
        {
            "cancelled": True,
            "strike": strike,
            "promoted": promoted.get("user_name") if promoted else None,
            "message": reply_msg,
            "server_now": rules.to_utc_iso(now),
        },
    )


def handle_checkin(table, hostel: Dict[str, Any], user: Dict[str, Any], body: Dict[str, Any]) -> Dict[str, Any]:
    booking_sk = _resolve_booking_sk(body)
    if not booking_sk:
        return _error(400, "Specify booking_sk or (geyser_id, date, hhmm).")

    hostel_id = hostel["hostel_id"]
    uid = user["uid"]
    resp = table.get_item(Key={"PK": f"HOSTEL#{hostel_id}", "SK": booking_sk})
    booking = resp.get("Item")
    if not booking:
        return _error(404, "Booking not found — maybe it timed out?")
    if booking.get("uid") != uid:
        return _error(403, "That's not your geyser slot!")
    if booking.get("status") != "BOOKED":
        return _error(400, f"Already in status '{booking.get('status')}'.")

    now = rules.utc_now()
    slot_start_dt = rules.parse_iso(booking.get("slot_start")) or now
    checkin_from_dt = rules.parse_iso(booking.get("checkin_from")) or (slot_start_dt - timedelta(minutes=10))
    grace_until_dt = rules.parse_iso(booking.get("grace_until")) or (slot_start_dt + timedelta(minutes=10))

    if now < checkin_from_dt:
        mins_left = int((checkin_from_dt - now).total_seconds() // 60) + 1
        return _error(400, f"Thoda sabr kar bhai! Check-in opens 10 mins before slot (~{mins_left}m left).")
    if now > grace_until_dt:
        return _error(400, "Grace window closed! Step Functions is sending you to Thanda Club.")

    # Check if this geyser is currently STAYING_HOT for a hot handoff.
    geyser_id = booking["geyser_id"]
    today_bookings = _query_prefix(table, hostel_id, f"BOOK#{booking['date']}#{geyser_id}#")
    geyser_cfg = _geyser_map(hostel).get(geyser_id, {"id": geyser_id, "name": geyser_id})
    current_status = rules.compute_geyser_status(
        geyser=geyser_cfg,
        bookings_for_geyser=today_bookings,
        now_utc=now,
        heat_minutes=int(hostel.get("heat_minutes", rules.HEAT_MINUTES)),
        stay_hot_minutes=int(hostel.get("stay_hot_minutes", rules.STAY_HOT_MINUTES)),
    )
    hot_handoff = current_status["status"] == "STAYING_HOT"

    now_iso = rules.to_utc_iso(now)
    try:
        table.update_item(
            Key={"PK": f"HOSTEL#{hostel_id}", "SK": booking_sk},
            UpdateExpression="SET #st = :ci, checked_in_at = :now, hot_handoff = :hh, updated_at = :now",
            ConditionExpression="booking_id = :bid AND #st = :booked",
            ExpressionAttributeNames={"#st": "status"},
            ExpressionAttributeValues={
                ":ci": "CHECKED_IN",
                ":now": now_iso,
                ":hh": hot_handoff,
                ":bid": booking["booking_id"],
                ":booked": "BOOKED",
            },
        )
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
            return _error(409, "Could not check in — slot state changed.")
        raise

    table.update_item(
        Key={"PK": f"HOSTEL#{hostel_id}", "SK": f"USER#{uid}"},
        UpdateExpression="SET score = if_not_exists(score, :zero) + :one",
        ExpressionAttributeValues={":zero": 0, ":one": 1},
    )

    geyser_name = geyser_cfg["name"]
    if hot_handoff:
        msg = f"Hot handoff! {user.get('name')} switched ON {geyser_name} with zero wait!"
    else:
        msg = f"{user.get('name')} (Room {user.get('room')}) switched ON {geyser_name}. Heating up!"
    workflow.log_event(table, hostel_id, msg, event_type="checkin", now_utc=now)

    return _json_response(
        200,
        {
            "checked_in": True,
            "hot_handoff": hot_handoff,
            "checked_in_at": now_iso,
            "server_now": now_iso,
        },
    )


def handle_done(table, hostel: Dict[str, Any], user: Dict[str, Any], body: Dict[str, Any]) -> Dict[str, Any]:
    booking_sk = _resolve_booking_sk(body)
    if not booking_sk:
        return _error(400, "Specify booking_sk or (geyser_id, date, hhmm).")

    hostel_id = hostel["hostel_id"]
    uid = user["uid"]
    resp = table.get_item(Key={"PK": f"HOSTEL#{hostel_id}", "SK": booking_sk})
    booking = resp.get("Item")
    if not booking:
        return _error(404, "Booking not found.")
    if booking.get("uid") != uid:
        return _error(403, "You can only finish your own shower session!")
    if booking.get("status") != "CHECKED_IN":
        return _error(400, "Switch ON the geyser first before tapping 'I'm out'.")

    now = rules.utc_now()
    now_iso = rules.to_utc_iso(now)
    try:
        table.update_item(
            Key={"PK": f"HOSTEL#{hostel_id}", "SK": booking_sk},
            UpdateExpression="SET #st = :done, done_at = :now, updated_at = :now",
            ConditionExpression="booking_id = :bid AND #st = :ci",
            ExpressionAttributeNames={"#st": "status"},
            ExpressionAttributeValues={
                ":done": "DONE",
                ":now": now_iso,
                ":bid": booking["booking_id"],
                ":ci": "CHECKED_IN",
            },
        )
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
            return _error(409, "Could not mark done — slot state changed.")
        raise

    stay_hot = int(hostel.get("stay_hot_minutes", rules.STAY_HOT_MINUTES))
    geyser_name = _geyser_map(hostel).get(booking["geyser_id"], {}).get("name", booking["geyser_id"])
    workflow.log_event(
        table,
        hostel_id,
        f"{user.get('name')} is out! {geyser_name} stays hot for {stay_hot} mins — grab the hot handoff!",
        event_type="done",
        now_utc=now,
    )

    return _json_response(
        200,
        {
            "done": True,
            "done_at": now_iso,
            "server_now": now_iso,
        },
    )


def handle_waitlist_join(table, hostel: Dict[str, Any], user: Dict[str, Any], body: Dict[str, Any]) -> Dict[str, Any]:
    geyser_id = str(body.get("geyser_id", "")).strip()
    date_str = str(body.get("date", "")).strip()
    hhmm = rules.normalize_hhmm(str(body.get("hhmm", "")))
    now = rules.utc_now()
    hostel_id = hostel["hostel_id"]
    uid = user["uid"]

    gmap = _geyser_map(hostel)
    if geyser_id not in gmap:
        return _error(400, "Unknown geyser selected.")
    if not rules.is_valid_booking_date(date_str, now):
        return _error(400, "Waitlist is only for today or tomorrow.")
    if not rules.is_valid_slot_hhmm(hhmm, int(hostel.get("slot_minutes", rules.SLOT_MINUTES))):
        return _error(400, "Invalid slot time.")

    booking_resp = table.get_item(
        Key={"PK": f"HOSTEL#{hostel_id}", "SK": f"BOOK#{date_str}#{geyser_id}#{hhmm}"}
    )
    booking = booking_resp.get("Item")
    if not booking:
        return _error(400, "This slot is literally free! Just book it directly.")
    if booking.get("uid") == uid:
        return _error(400, "You already own this slot, boss!")
    if booking.get("status") != "BOOKED":
        return _error(400, "This slot is already in progress or finished — try the next one.")

    user_bookings = workflow.fetch_user_bookings_7d(table, hostel_id, uid, now)
    allowed, reason = rules.check_booking_eligibility(
        user=user,
        user_bookings=user_bookings,
        target_date_str=date_str,
        hhmm=hhmm,
        now_utc=now,
        prime_start=hostel.get("prime_start", rules.PRIME_START),
        prime_end=hostel.get("prime_end", rules.PRIME_END),
    )
    if not allowed:
        return _error(400, reason or "Not eligible for this slot.")

    existing_wait = _query_prefix(table, hostel_id, f"WAIT#{date_str}#{geyser_id}#{hhmm}#")
    if any(w.get("uid") == uid for w in existing_wait):
        return _error(400, "You're already in the waitlist queue for this slot!")

    ms = int(now.timestamp() * 1000)
    now_iso = rules.to_utc_iso(now)
    table.put_item(
        Item={
            "PK": f"HOSTEL#{hostel_id}",
            "SK": f"WAIT#{date_str}#{geyser_id}#{hhmm}#{ms:013d}#{uid}",
            "uid": uid,
            "user_name": user.get("name"),
            "room": user.get("room"),
            "geyser_id": geyser_id,
            "date": date_str,
            "hhmm": hhmm,
            "joined_at": now_iso,
            "ttl": int(now.timestamp()) + 3 * 86400,
        }
    )

    display_time = rules.format_hhmm_display(hhmm)
    workflow.log_event(
        table,
        hostel_id,
        f"{user.get('name')} joined waitlist for {gmap[geyser_id]['name']} at {display_time}.",
        event_type="waitlist",
        now_utc=now,
    )
    return _json_response(201, {"waitlisted": True, "server_now": now_iso})


def handle_waitlist_leave(table, hostel: Dict[str, Any], user: Dict[str, Any], body: Dict[str, Any]) -> Dict[str, Any]:
    geyser_id = str(body.get("geyser_id", "")).strip()
    date_str = str(body.get("date", "")).strip()
    hhmm = rules.normalize_hhmm(str(body.get("hhmm", "")))
    if not geyser_id or not date_str or not hhmm:
        return _error(400, "Specify geyser_id, date, and hhmm.")

    hostel_id = hostel["hostel_id"]
    uid = user["uid"]
    entries = _query_prefix(table, hostel_id, f"WAIT#{date_str}#{geyser_id}#{hhmm}#")
    removed = False
    for entry in entries:
        if entry.get("uid") == uid:
            table.delete_item(Key={"PK": f"HOSTEL#{hostel_id}", "SK": entry["SK"]})
            removed = True

    return _json_response(
        200,
        {"removed": removed, "server_now": rules.to_utc_iso(rules.utc_now())},
    )


def handle_demo_seed(table, hostel: Dict[str, Any], _user: Dict[str, Any]) -> Dict[str, Any]:
    hostel_id = hostel["hostel_id"]
    now = rules.utc_now()
    now_iso = rules.to_utc_iso(now)
    today_ist = rules.ist_date_str(now)
    demo_grace = int(os.environ.get("DEMO_GRACE_SECONDS", 45))

    table.update_item(
        Key={"PK": f"HOSTEL#{hostel_id}", "SK": "META"},
        UpdateExpression="SET demo = :t",
        ExpressionAttributeValues={":t": True},
    )

    fake_residents = [
        {"uid": "demo-rohan", "name": "Rohan", "room": "204", "score": 2, "no_shows": 2},
        {"uid": "demo-aman", "name": "Aman", "room": "108", "score": 9, "no_shows": 0},
        {"uid": "demo-priya", "name": "Priya", "room": "302", "score": 11, "no_shows": 0},
        {"uid": "demo-kabir", "name": "Kabir", "room": "112", "score": 1, "no_shows": 3},
        {"uid": "demo-sneha", "name": "Sneha", "room": "215", "score": 7, "no_shows": 0},
        {"uid": "demo-vikram", "name": "Vikram", "room": "309", "score": 6, "no_shows": 1},
        {"uid": "demo-ananya", "name": "Ananya", "room": "105", "score": 8, "no_shows": 0},
        {"uid": "demo-dev", "name": "Dev", "room": "219", "score": 4, "no_shows": 1},
    ]

    for r in fake_residents:
        table.put_item(
            Item={
                "PK": f"HOSTEL#{hostel_id}",
                "SK": f"USER#{r['uid']}",
                "uid": r["uid"],
                "hostel_id": hostel_id,
                "name": r["name"],
                "room": r["room"],
                "token": f"{hostel_id}.{r['uid']}.demo",
                "score": r["score"],
                "no_shows": r["no_shows"],
                "created_at": now_iso,
            }
        )

    # Clean up previous demo-* bookings and waitlists so re-seeding is safe.
    for prefix in (f"BOOK#{today_ist}#", f"WAIT#{today_ist}#", f"HIST#{today_ist}#"):
        for item in _query_prefix(table, hostel_id, prefix):
            if str(item.get("uid", "")).startswith("demo-"):
                table.delete_item(Key={"PK": item["PK"], "SK": item["SK"]})

    geysers = hostel.get("geysers") or rules.DEFAULT_GEYSERS
    g1 = geysers[0]["id"]
    g2 = geysers[min(1, len(geysers) - 1)]["id"]
    g3 = geysers[min(2, len(geysers) - 1)]["id"]
    slot_minutes = int(hostel.get("slot_minutes", rules.SLOT_MINUTES))

    def put_demo_booking(
        resident: Dict[str, Any],
        geyser_id: str,
        hhmm: str,
        status: str,
        grace_dt,
        checked_in_at=None,
        done_at=None,
        start_timer: bool = False,
    ) -> None:
        bid = uuid.uuid4().hex
        sk = f"BOOK#{today_ist}#{geyser_id}#{hhmm}"
        s_dt, e_dt = rules.slot_datetimes_utc(today_ist, hhmm, slot_minutes)
        item = {
            "PK": f"HOSTEL#{hostel_id}",
            "SK": sk,
            "GSI1PK": f"USER#{hostel_id}#{resident['uid']}",
            "GSI1SK": f"BOOK#{today_ist}#{geyser_id}#{hhmm}#{bid}",
            "booking_id": bid,
            "uid": resident["uid"],
            "user_name": resident["name"],
            "room": resident["room"],
            "geyser_id": geyser_id,
            "date": today_ist,
            "hhmm": hhmm,
            "slot_start": rules.to_utc_iso(s_dt),
            "slot_end": rules.to_utc_iso(e_dt),
            "checkin_from": rules.to_utc_iso(now - timedelta(minutes=5)),
            "grace_until": rules.to_utc_iso(grace_dt),
            "status": status,
            "created_at": now_iso,
            "updated_at": now_iso,
            "ttl": int(now.timestamp()) + 14 * 86400,
        }
        if checked_in_at:
            item["checked_in_at"] = rules.to_utc_iso(checked_in_at)
        if done_at:
            item["done_at"] = rules.to_utc_iso(done_at)
        try:
            table.put_item(Item=item, ConditionExpression="attribute_not_exists(PK)")
            if start_timer:
                workflow.start_booking_timer(hostel_id, sk, bid, item["grace_until"])
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") != "ConditionalCheckFailedException":
                raise

    by_uid = {r["uid"]: r for r in fake_residents}

    # Geyser A: STAYING_HOT (done 6 mins ago) + near-expiry 07:00 slot with 2 waitlisted
    put_demo_booking(
        by_uid["demo-priya"],
        g1,
        "0615",
        "DONE",
        now + timedelta(minutes=10),
        checked_in_at=now - timedelta(minutes=20),
        done_at=now - timedelta(minutes=6),
    )
    put_demo_booking(
        by_uid["demo-rohan"],
        g1,
        "0700",
        "BOOKED",
        now + timedelta(seconds=demo_grace),
        start_timer=True,
    )
    put_demo_booking(
        by_uid["demo-sneha"],
        g1,
        "0730",
        "BOOKED",
        now + timedelta(hours=3),
    )

    # Geyser B: HEATING (checked in 4 mins ago) + near-expiry 07:15 slot with waitlist
    put_demo_booking(
        by_uid["demo-vikram"],
        g2,
        "0645",
        "CHECKED_IN",
        now + timedelta(minutes=10),
        checked_in_at=now - timedelta(minutes=4),
    )
    put_demo_booking(
        by_uid["demo-ananya"],
        g2,
        "0715",
        "BOOKED",
        now + timedelta(seconds=demo_grace + 15),
        start_timer=True,
    )
    put_demo_booking(
        by_uid["demo-kabir"],
        g2,
        "0800",
        "BOOKED",
        now + timedelta(hours=3),
    )

    # Geyser C: COLD, with 1 evening booking
    put_demo_booking(
        by_uid["demo-dev"],
        g3,
        "1830",
        "BOOKED",
        now + timedelta(hours=4),
    )

    # Waitlist on Geyser A 07:00 (Aman & Kabir) and Geyser B 07:15 (Dev)
    for idx, (res, gid, hhmm) in enumerate(
        [
            (by_uid["demo-aman"], g1, "0700"),
            (by_uid["demo-kabir"], g1, "0700"),
            (by_uid["demo-dev"], g2, "0715"),
        ]
    ):
        ms = int(now.timestamp() * 1000) + idx
        table.put_item(
            Item={
                "PK": f"HOSTEL#{hostel_id}",
                "SK": f"WAIT#{today_ist}#{gid}#{hhmm}#{ms:013d}#{res['uid']}",
                "uid": res["uid"],
                "user_name": res["name"],
                "room": res["room"],
                "geyser_id": gid,
                "date": today_ist,
                "hhmm": hhmm,
                "joined_at": rules.to_utc_iso(now + timedelta(seconds=idx)),
                "ttl": int(now.timestamp()) + 3 * 86400,
            }
        )

    workflow.log_event(
        table,
        hostel_id,
        f"Demo mode ON! 8 residents loaded. Watch Rohan's 7:00 AM slot auto-release in {demo_grace}s!",
        event_type="demo",
        now_utc=now,
    )

    return _json_response(
        200,
        {
            "seeded": True,
            "demo_grace_seconds": demo_grace,
            "server_now": now_iso,
        },
    )


def lambda_handler(event: Dict[str, Any], _context: Any) -> Dict[str, Any]:
    http_info = event.get("requestContext", {}).get("http", {})
    method = (http_info.get("method") or event.get("httpMethod") or "").upper()
    raw_path = event.get("rawPath") or event.get("path") or "/"
    path = raw_path.rstrip("/") or "/"

    if method == "OPTIONS":
        return {"statusCode": 204, "headers": CORS_HEADERS, "body": ""}

    table = workflow.get_table()
    body = _parse_body(event)

    if method == "POST" and path == "/hostels":
        return handle_create_hostel(table, body)
    if method == "POST" and path == "/join":
        return handle_join_hostel(table, body)

    hostel, user, auth_err = _authenticate(table, event)
    if auth_err:
        return auth_err
    assert hostel is not None and user is not None

    if method == "GET" and path == "/board":
        return handle_get_board(table, hostel, user, event.get("queryStringParameters") or {})
    if method == "POST" and path == "/book":
        return handle_book(table, hostel, user, body)
    if method == "POST" and path == "/cancel":
        return handle_cancel(table, hostel, user, body)
    if method == "POST" and path == "/checkin":
        return handle_checkin(table, hostel, user, body)
    if method == "POST" and path == "/done":
        return handle_done(table, hostel, user, body)
    if method == "POST" and path == "/waitlist":
        return handle_waitlist_join(table, hostel, user, body)
    if method == "POST" and path == "/waitlist/leave":
        return handle_waitlist_leave(table, hostel, user, body)
    if method == "POST" and path == "/demo/seed":
        return handle_demo_seed(table, hostel, user)

    return _error(404, f"Route not found: {method} {path}")
