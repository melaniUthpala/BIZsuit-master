"""Integration coverage for attendance, leave and payroll workflows."""
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
import pytest

from tests.conftest import create_staff, create_tenant
from app.core.config import settings


def _staff_id(rows, email):
    return next(row["id"] for row in rows if row["email"] == email)


def _business_today():
    try:
        return datetime.now(ZoneInfo(settings.TIMEZONE)).date()
    except Exception:
        return datetime.now(ZoneInfo("Asia/Colombo")).date()


@pytest.mark.asyncio
async def test_attendance_clock_in_out_and_duplicate_protection(client, fresh_tenant):
    owner = fresh_tenant["headers"]
    staff = await create_staff(client, owner, "waiter")
    staff_rows = (await client.get("/api/v1/staff", headers=owner)).json()
    staff_id = _staff_id(staff_rows, staff["email"])

    first = await client.post("/api/v1/attendance/punch-in", headers=staff["headers"])
    assert first.status_code == 200, first.text
    assert first.json()["staff_id"] == staff_id
    assert first.json()["clock_out"] is None

    duplicate = await client.post("/api/v1/attendance/punch-in", headers=staff["headers"])
    assert duplicate.status_code == 409

    history = await client.get("/api/v1/attendance", headers=owner, params={"staff_id": staff_id})
    assert history.status_code == 200
    assert len(history.json()) == 1

    closed = await client.post("/api/v1/attendance/punch-out", headers=staff["headers"])
    assert closed.status_code == 200
    assert closed.json()["clock_out"] is not None
    assert (await client.post("/api/v1/attendance/punch-out", headers=staff["headers"])).status_code == 409

    second = await client.post("/api/v1/attendance/punch-in", headers=staff["headers"])
    assert second.status_code == 200, second.text


@pytest.mark.asyncio
async def test_leave_request_overlap_and_owner_review(client, fresh_tenant):
    owner = fresh_tenant["headers"]
    staff = await create_staff(client, owner, "waiter")
    start = _business_today() + timedelta(days=30)
    end = start + timedelta(days=2)
    payload = {"start_date": start.isoformat(), "end_date": end.isoformat(), "leave_type": "annual", "reason": "Family"}

    created = await client.post("/api/v1/leave", headers=staff["headers"], json=payload)
    assert created.status_code == 200, created.text
    row = created.json()
    assert row["status"] == "pending"

    overlap = await client.post("/api/v1/leave", headers=staff["headers"], json={
        **payload, "start_date": (start + timedelta(days=1)).isoformat(),
    })
    assert overlap.status_code == 409

    approved = await client.patch(f"/api/v1/leave/{row['id']}", headers=owner, json={
        "status": "approved", "review_note": "Approved",
    })
    assert approved.status_code == 200, approved.text
    assert approved.json()["status"] == "approved"

    repeated = await client.patch(f"/api/v1/leave/{row['id']}", headers=owner, json={"status": "rejected"})
    assert repeated.status_code == 409

    past = await client.post("/api/v1/leave", headers=staff["headers"], json={
        **payload, "start_date": (_business_today() - timedelta(days=1)).isoformat(),
        "end_date": (_business_today() - timedelta(days=1)).isoformat(),
    })
    assert past.status_code == 422


@pytest.mark.asyncio
async def test_payroll_calculation_ownership_and_one_way_status(client, fresh_tenant):
    owner = fresh_tenant["headers"]
    staff = await create_staff(client, owner, "cashier")
    staff_rows = (await client.get("/api/v1/staff", headers=owner)).json()
    staff_id = _staff_id(staff_rows, staff["email"])

    payload = {
        "staff_id": staff_id,
        "period_start": "2026-01-01",
        "period_end": "2026-01-31",
        "base_salary": "1000.00",
        "overtime_hours": "2",
        "overtime_rate": "50",
        "bonus": "100",
        "deductions": "50",
        "currency": "lkr",
    }
    created = await client.post("/api/v1/payroll", headers=owner, json=payload)
    assert created.status_code == 200, created.text
    entry = created.json()
    assert entry["net_pay"] == "1150.00"
    assert entry["currency"] == "LKR"
    assert entry["status"] == "draft"

    duplicate = await client.post("/api/v1/payroll", headers=owner, json=payload)
    assert duplicate.status_code == 409

    invalid_net = await client.post("/api/v1/payroll", headers=owner, json={**payload, "deductions": "2000"})
    assert invalid_net.status_code == 422

    skipped_approval = await client.patch(f"/api/v1/payroll/{entry['id']}", headers=owner, json={"status": "paid"})
    assert skipped_approval.status_code == 409

    approved = await client.patch(f"/api/v1/payroll/{entry['id']}", headers=owner, json={"status": "approved"})
    assert approved.status_code == 200, approved.text
    paid = await client.patch(f"/api/v1/payroll/{entry['id']}", headers=owner, json={"status": "paid"})
    assert paid.status_code == 200, paid.text
    assert paid.json()["paid_at"] is not None

    reverted = await client.patch(f"/api/v1/payroll/{entry['id']}", headers=owner, json={"status": "draft"})
    assert reverted.status_code == 409

    own_rows = await client.get("/api/v1/payroll", headers=staff["headers"])
    assert own_rows.status_code == 200
    assert [row["id"] for row in own_rows.json()] == [entry["id"]]

    other = await create_staff(client, owner, "waiter")
    other_rows = await client.get("/api/v1/payroll", headers=other["headers"])
    assert other_rows.status_code == 200
    assert other_rows.json() == []


@pytest.mark.asyncio
async def test_payroll_rejects_staff_from_another_business(client, fresh_tenant):
    owner_a = fresh_tenant["headers"]
    staff_biz_a = await create_staff(client, owner_a, "cashier")
    other_business = await create_tenant(client, "payroll_other_business", gst=False)
    staff_biz_b = await create_staff(client, other_business["headers"], "cashier")
    staff_rows_b = (await client.get("/api/v1/staff", headers=other_business["headers"])).json()
    foreign_staff_id = _staff_id(staff_rows_b, staff_biz_b["email"])

    response = await client.post("/api/v1/payroll", headers=owner_a, json={
        "staff_id": foreign_staff_id,
        "period_start": "2026-02-01",
        "period_end": "2026-02-28",
        "base_salary": "1000",
        "currency": "LKR",
    })
    assert response.status_code == 404
