"""Staff leave requests and owner review workflow."""
import uuid
from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.tenant import get_tenant_db
from app.models import LeaveRequest, TenantUser
from app.services.access import Access, require

router = APIRouter(prefix="/leave", tags=["Leave"])


def _business_today() -> date:
    try:
        return datetime.now(ZoneInfo(settings.TIMEZONE)).date()
    except Exception:
        return datetime.now(ZoneInfo("Asia/Colombo")).date()


async def _lock_staff(db: AsyncSession, tenant_id: str, staff_id: str) -> None:
    # Serializes create/review operations for one employee and prevents concurrent overlap races.
    member = (await db.execute(
        select(TenantUser).where(
            TenantUser.tenant_id == tenant_id,
            TenantUser.id == staff_id,
            TenantUser.is_active.is_(True),
        ).with_for_update()
    )).scalars().first()
    if member is None:
        raise HTTPException(status_code=403, detail="Active staff profile required")


class LeaveCreate(BaseModel):
    start_date: date
    end_date: date
    leave_type: str = Field(default="annual", min_length=2, max_length=30)
    reason: str | None = Field(default=None, max_length=1000)


class LeaveReview(BaseModel):
    status: str
    review_note: str | None = Field(default=None, max_length=1000)


def _item(row):
    return {
        "id": str(row.id),
        "staff_id": str(row.staff_id),
        "start_date": row.start_date.isoformat(),
        "end_date": row.end_date.isoformat(),
        "leave_type": row.leave_type,
        "reason": row.reason,
        "status": row.status,
        "review_note": row.review_note,
        "reviewed_at": row.reviewed_at.isoformat() if row.reviewed_at else None,
        "created_at": row.created_at.isoformat() + "Z",
    }


@router.post("")
async def create_leave(
    data: LeaveCreate,
    access: Access = Depends(require("staff.view", feature="staff")),
    db: AsyncSession = Depends(get_tenant_db),
):
    if not access.staff_id:
        raise HTTPException(status_code=403, detail="This account is not linked to a staff profile")
    if data.end_date < data.start_date:
        raise HTTPException(status_code=422, detail="End date must be on or after start date")
    if data.start_date < _business_today():
        raise HTTPException(status_code=422, detail="Leave cannot start in the past")

    await _lock_staff(db, access.tenant_id, access.staff_id)
    overlap = (await db.execute(select(LeaveRequest.id).where(
        LeaveRequest.tenant_id == access.tenant_id,
        LeaveRequest.staff_id == access.staff_id,
        LeaveRequest.status.in_(["pending", "approved"]),
        LeaveRequest.start_date <= data.end_date,
        LeaveRequest.end_date >= data.start_date,
    ))).first()
    if overlap:
        raise HTTPException(status_code=409, detail="A pending or approved leave request overlaps these dates")

    row = LeaveRequest(
        tenant_id=access.tenant_id,
        staff_id=access.staff_id,
        start_date=data.start_date,
        end_date=data.end_date,
        leave_type=data.leave_type,
        reason=data.reason,
        status="pending",
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return _item(row)


@router.get("")
async def list_leave(
    status: str | None = Query(default=None),
    access: Access = Depends(require("staff.view", feature="staff")),
    db: AsyncSession = Depends(get_tenant_db),
):
    if status and status not in {"pending", "approved", "rejected"}:
        raise HTTPException(status_code=422, detail="Invalid leave status")
    query = select(LeaveRequest).where(LeaveRequest.tenant_id == access.tenant_id)
    if not access.is_owner:
        if not access.staff_id:
            raise HTTPException(status_code=403, detail="Staff profile required")
        query = query.where(LeaveRequest.staff_id == access.staff_id)
    if status:
        query = query.where(LeaveRequest.status == status)
    rows = (await db.execute(query.order_by(LeaveRequest.created_at.desc()).limit(300))).scalars().all()
    return [_item(row) for row in rows]


@router.patch("/{request_id}")
async def review_leave(
    request_id: uuid.UUID,
    data: LeaveReview,
    access: Access = Depends(require("staff.manage", feature="staff")),
    db: AsyncSession = Depends(get_tenant_db),
):
    if not access.is_owner:
        raise HTTPException(status_code=403, detail="Only the business owner can review leave requests")
    if data.status not in {"approved", "rejected"}:
        raise HTTPException(status_code=422, detail="Status must be approved or rejected")

    row = (await db.execute(select(LeaveRequest).where(
        LeaveRequest.tenant_id == access.tenant_id,
        LeaveRequest.id == request_id,
    ))).scalars().first()
    if row is None:
        raise HTTPException(status_code=404, detail="Leave request not found")

    await _lock_staff(db, access.tenant_id, str(row.staff_id))
    # Refresh after taking the per-staff lock so concurrent reviews cannot both act on stale "pending" state.
    row = (await db.execute(select(LeaveRequest).where(
        LeaveRequest.tenant_id == access.tenant_id,
        LeaveRequest.id == request_id,
    ).with_for_update().execution_options(populate_existing=True))).scalars().first()
    if row is None:
        raise HTTPException(status_code=404, detail="Leave request not found")
    if row.status != "pending":
        raise HTTPException(status_code=409, detail="This leave request has already been reviewed")

    if data.status == "approved":
        overlap = (await db.execute(select(LeaveRequest.id).where(
            LeaveRequest.tenant_id == access.tenant_id,
            LeaveRequest.staff_id == row.staff_id,
            LeaveRequest.id != row.id,
            LeaveRequest.status == "approved",
            LeaveRequest.start_date <= row.end_date,
            LeaveRequest.end_date >= row.start_date,
        ))).first()
        if overlap:
            raise HTTPException(status_code=409, detail="Another approved leave request overlaps these dates")

    row.status = data.status
    row.review_note = data.review_note
    row.reviewer_staff_id = access.staff_id
    row.reviewed_at = datetime.now(timezone.utc).replace(tzinfo=None)
    await db.commit()
    await db.refresh(row)
    return _item(row)
