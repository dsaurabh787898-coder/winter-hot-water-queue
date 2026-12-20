"""Step Functions task Lambda and shared booking release/promotion helpers."""

import json
import os
import time
import uuid
from datetime import timedelta
from typing import Any, Dict, List, Optional, Tuple

import boto3
from boto3.dynamodb.conditions import Key
from boto3.dynamodb.types import TypeSerializer
from botocore.exceptions import ClientError

import rules

_dynamodb = boto3.resource("dynamodb")
_sfn = boto3.client("stepfunctions")
_serializer = TypeSerializer()


def get_table():
    return _dynamodb.Table(os.environ["TABLE_NAME"])


def _serialize_item(item: Dict[str, Any]) -> Dict[str, Any]:
    cleaned = {k: v for k, v in item.items() if v is not None}
    return _serializer.serialize(cleaned)["M"]


def fetch_user_bookings_7d(table, hostel_id: str, uid: str, now_utc) -> List[Dict[str, Any]]:
    cutoff_date = (now_utc.astimezone(rules.IST).date() - timedelta(days=7)).strftime("%Y-%m-%d")
    resp = table.query(
        IndexName="GSI1",
        KeyConditionExpression=Key("GSI1PK").eq(f"USER#{hostel_id}#{uid}")
        & Key("GSI1SK").gte(f"BOOK#{cutoff_date}#"),
    )
    return resp.get("Items", [])


def fetch_hostel_users(table, hostel_id: str) -> Dict[str, Dict[str, Any]]:
    resp = table.query(
        KeyConditionExpression=Key("PK").eq(f"HOSTEL#{hostel_id}")
        & Key("SK").begins_with("USER#"),
    )
    return {u["uid"]: u for u in resp.get("Items", []) if u.get("uid")}


def log_event(table, hostel_id: str, message: str, event_type: str = "info", now_utc=None) -> None:
    now = now_utc or rules.utc_now()
    ms = int(time.time() * 1000)
    suffix = uuid.uuid4().hex[:6]
    table.put_item(
        Item={
            "PK": f"HOSTEL#{hostel_id}",
            "SK": f"EVENT#{ms:013d}#{suffix}",
            "type": event_type,
            "message": message,
            "created_at": rules.to_utc_iso(now),
            "ttl": int(now.timestamp()) + 86400,
        }
    )


def start_booking_timer(
    hostel_id: str,
    booking_sk: str,
    booking_id: str,
    grace_until: str,
) -> Optional[str]:
    sm_arn = os.environ.get("STATE_MACHINE_ARN", "")
    if not sm_arn:
        return None
    exec_name = f"bk-{booking_id}"[:80]
    resp = _sfn.start_execution(
        stateMachineArn=sm_arn,
        name=exec_name,
        input=json.dumps(
            {
                "hostel_id": hostel_id,
                "booking_sk": booking_sk,
                "booking_id": booking_id,
                "grace_until": grace_until,
            }
        ),
    )
    return resp.get("executionArn")


def archive_and_release_booking(
    table,
    hostel_id: str,
    booking: Dict[str, Any],
    new_status: str,
    strike: bool,
    score_delta: int,
    no_show_delta: int,
    new_thanda_until: Optional[str],
    now_utc,
) -> bool:
    """Atomically delete active BOOK# item, write HIST# item, and update USER# stats."""
    now_iso = rules.to_utc_iso(now_utc)
    booking_sk = booking["SK"]
    booking_id = booking["booking_id"]
    uid = booking["uid"]
    date_str = booking["date"]
    geyser_id = booking["geyser_id"]
    hhmm = booking["hhmm"]

    hist_item = {
        "PK": f"HOSTEL#{hostel_id}",
        "SK": f"HIST#{date_str}#{geyser_id}#{hhmm}#{booking_id}",
        "GSI1PK": f"USER#{hostel_id}#{uid}",
        "GSI1SK": f"BOOK#{date_str}#{geyser_id}#{hhmm}#{booking_id}",
        "booking_id": booking_id,
        "uid": uid,
        "user_name": booking.get("user_name"),
        "room": booking.get("room"),
        "geyser_id": geyser_id,
        "date": date_str,
        "hhmm": hhmm,
        "slot_start": booking.get("slot_start"),
        "slot_end": booking.get("slot_end"),
        "grace_until": booking.get("grace_until"),
        "created_at": booking.get("created_at"),
        "updated_at": now_iso,
        "status": new_status,
        "strike": strike,
        "strike_at": now_iso if strike else None,
        "ttl": int(now_utc.timestamp()) + 14 * 86400,
    }

    update_expr = "SET score = if_not_exists(score, :zero) + :sdelta, no_shows = if_not_exists(no_shows, :zero) + :ndelta"
    expr_vals: Dict[str, Any] = {
        ":zero": {"N": "0"},
        ":sdelta": {"N": str(score_delta)},
        ":ndelta": {"N": str(no_show_delta)},
    }
    if new_thanda_until:
        update_expr += ", thanda_mode_until = :tmu"
        expr_vals[":tmu"] = {"S": new_thanda_until}

    table_name = table.name
    try:
        table.meta.client.transact_write_items(
            TransactItems=[
                {
                    "Delete": {
                        "TableName": table_name,
                        "Key": {
                            "PK": {"S": f"HOSTEL#{hostel_id}"},
                            "SK": {"S": booking_sk},
                        },
                        "ConditionExpression": "booking_id = :bid AND #st = :booked",
                        "ExpressionAttributeNames": {"#st": "status"},
                        "ExpressionAttributeValues": {
                            ":bid": {"S": booking_id},
                            ":booked": {"S": "BOOKED"},
                        },
                    }
                },
                {
                    "Put": {
                        "TableName": table_name,
                        "Item": _serialize_item(hist_item),
                    }
                },
                {
                    "Update": {
                        "TableName": table_name,
                        "Key": {
                            "PK": {"S": f"HOSTEL#{hostel_id}"},
                            "SK": {"S": f"USER#{uid}"},
                        },
                        "UpdateExpression": update_expr,
                        "ExpressionAttributeValues": expr_vals,
                    }
                },
            ]
        )
        return True
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") == "TransactionCanceledException":
            return False
        raise


def promote_waitlist_for_slot(
    table,
    hostel: Dict[str, Any],
    date_str: str,
    geyser_id: str,
    hhmm: str,
    now_utc,
) -> Optional[Dict[str, Any]]:
    hostel_id = hostel["hostel_id"]
    wait_prefix = f"WAIT#{date_str}#{geyser_id}#{hhmm}#"
    resp = table.query(
        KeyConditionExpression=Key("PK").eq(f"HOSTEL#{hostel_id}")
        & Key("SK").begins_with(wait_prefix),
    )
    entries = resp.get("Items", [])
    if not entries:
        return None

    users_by_uid = fetch_hostel_users(table, hostel_id)
    bookings_by_uid: Dict[str, List[Dict[str, Any]]] = {}
    for entry in entries:
        uid = entry.get("uid")
        if uid and uid not in bookings_by_uid:
            bookings_by_uid[uid] = fetch_user_bookings_7d(table, hostel_id, uid, now_utc)

    prime_start = hostel.get("prime_start", rules.PRIME_START)
    prime_end = hostel.get("prime_end", rules.PRIME_END)

    winner = rules.select_waitlist_winner(
        waitlist_entries=entries,
        users_by_uid=users_by_uid,
        bookings_by_uid=bookings_by_uid,
        target_date_str=date_str,
        hhmm=hhmm,
        now_utc=now_utc,
        prime_start=prime_start,
        prime_end=prime_end,
    )
    if not winner:
        return None

    slot_minutes = int(hostel.get("slot_minutes", rules.SLOT_MINUTES))
    slot_start_dt, slot_end_dt = rules.slot_datetimes_utc(date_str, hhmm, slot_minutes)
    if hostel.get("demo"):
        grace_secs = int(os.environ.get("DEMO_GRACE_SECONDS", 45))
        grace_dt = now_utc + timedelta(seconds=grace_secs)
    else:
        grace_secs = int(hostel.get("grace_seconds", rules.GRACE_SECONDS))
        grace_dt = max(
            slot_start_dt + timedelta(seconds=grace_secs),
            now_utc + timedelta(minutes=5),
        )
    checkin_from_dt = min(slot_start_dt - timedelta(minutes=10), now_utc)

    new_booking_id = uuid.uuid4().hex
    booking_sk = f"BOOK#{date_str}#{geyser_id}#{hhmm}"
    winner_uid = winner["uid"]
    now_iso = rules.to_utc_iso(now_utc)
    grace_iso = rules.to_utc_iso(grace_dt)

    new_booking = {
        "PK": f"HOSTEL#{hostel_id}",
        "SK": booking_sk,
        "GSI1PK": f"USER#{hostel_id}#{winner_uid}",
        "GSI1SK": f"BOOK#{date_str}#{geyser_id}#{hhmm}#{new_booking_id}",
        "booking_id": new_booking_id,
        "uid": winner_uid,
        "user_name": winner.get("user_name"),
        "room": winner.get("room"),
        "geyser_id": geyser_id,
        "date": date_str,
        "hhmm": hhmm,
        "slot_start": rules.to_utc_iso(slot_start_dt),
        "slot_end": rules.to_utc_iso(slot_end_dt),
        "checkin_from": rules.to_utc_iso(checkin_from_dt),
        "grace_until": grace_iso,
        "status": "BOOKED",
        "promoted": True,
        "created_at": now_iso,
        "updated_at": now_iso,
        "ttl": int(now_utc.timestamp()) + 14 * 86400,
    }

    try:
        table.put_item(
            Item=new_booking,
            ConditionExpression="attribute_not_exists(PK)",
        )
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
            return None
        raise

    table.delete_item(
        Key={"PK": f"HOSTEL#{hostel_id}", "SK": winner["SK"]},
    )
    start_booking_timer(hostel_id, booking_sk, new_booking_id, grace_iso)
    return new_booking


def handle_check_status(event: Dict[str, Any]) -> Dict[str, Any]:
    hostel_id = event["hostel_id"]
    booking_sk = event["booking_sk"]
    booking_id = event["booking_id"]
    table = get_table()
    resp = table.get_item(Key={"PK": f"HOSTEL#{hostel_id}", "SK": booking_sk})
    item = resp.get("Item")
    if not item:
        return {"still_booked": False, "reason": "not_found"}
    if item.get("booking_id") != booking_id:
        return {"still_booked": False, "reason": "replaced"}
    if item.get("status") != "BOOKED":
        return {"still_booked": False, "reason": f"status_{item.get('status')}"}
    return {"still_booked": True}


def handle_mark_noshow_and_promote(event: Dict[str, Any]) -> Dict[str, Any]:
    hostel_id = event["hostel_id"]
    booking_sk = event["booking_sk"]
    booking_id = event["booking_id"]
    table = get_table()

    booking_resp = table.get_item(Key={"PK": f"HOSTEL#{hostel_id}", "SK": booking_sk})
    booking = booking_resp.get("Item")
    if not booking or booking.get("booking_id") != booking_id or booking.get("status") != "BOOKED":
        return {"processed": False, "idempotent": True}

    meta_resp = table.get_item(Key={"PK": f"HOSTEL#{hostel_id}", "SK": "META"})
    hostel = meta_resp.get("Item")
    if not hostel:
        return {"processed": False, "reason": "hostel_missing"}

    now = rules.utc_now()
    uid = booking["uid"]
    user_resp = table.get_item(Key={"PK": f"HOSTEL#{hostel_id}", "SK": f"USER#{uid}"})
    user = user_resp.get("Item") or {}
    user_bookings = fetch_user_bookings_7d(table, hostel_id, uid, now)
    new_thanda_until = rules.compute_thanda_mode_until(
        user_bookings=user_bookings,
        new_strike_utc=now,
        current_thanda_until_iso=user.get("thanda_mode_until"),
    )

    released = archive_and_release_booking(
        table=table,
        hostel_id=hostel_id,
        booking=booking,
        new_status="NO_SHOW",
        strike=True,
        score_delta=-2,
        no_show_delta=1,
        new_thanda_until=new_thanda_until,
        now_utc=now,
    )
    if not released:
        return {"processed": False, "idempotent": True}

    promoted = promote_waitlist_for_slot(
        table=table,
        hostel=hostel,
        date_str=booking["date"],
        geyser_id=booking["geyser_id"],
        hhmm=booking["hhmm"],
        now_utc=now,
    )

    display_time = rules.format_hhmm_display(booking["hhmm"])
    user_name = booking.get("user_name", "Someone")
    if promoted:
        msg = (
            f"{user_name}'s {display_time} slot expired. Thanda pani for {user_name}. "
            f"{promoted.get('user_name')} moves up!"
        )
    else:
        msg = f"{user_name}'s {display_time} slot expired. Thanda pani for {user_name}! Slot is free now."

    log_event(table, hostel_id, msg, event_type="noshow", now_utc=now)
    return {
        "processed": True,
        "promoted_uid": promoted.get("uid") if promoted else None,
    }


def lambda_handler(event: Dict[str, Any], _context: Any) -> Dict[str, Any]:
    action = event.get("action")
    if action == "check_status":
        return handle_check_status(event)
    if action == "mark_noshow_and_promote":
        return handle_mark_noshow_and_promote(event)
    raise ValueError(f"Unsupported workflow action: {action}")
