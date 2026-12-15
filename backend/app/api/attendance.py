"""Staff clock-in/out and attendance history."""
import uuid
from datetime import date, datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.core.tenant import get_tenant_db
from app.models import AttendanceRecord, TenantUser
from app.services.access import Access, require

router = APIRouter(prefix="/attendance", tags=["Attendance"])

def _item(row):
    return {"id": str(row.id), "staff_id": str(row.staff_id), "work_date": row.work_date.isoformat(),
            "clock_in": row.clock_in.isoformat() + "Z",
            "clock_out": row.clock_out.isoformat() + "Z" if row.clock_out else None,
            "status": row.status, "note": row.note}

@router.post("/punch-in")
async def punch_in(access: Access = Depends(require("staff.view", feature="staff")), db: AsyncSession = Depends(get_tenant_db)):
    if not access.staff_id:
        raise HTTPException(status_code=403, detail="This account is not linked to a staff profile")
    today = date.today()
    current = (await db.execute(select(AttendanceRecord).where(
        AttendanceRecord.tenant_id == access.tenant_id, AttendanceRecord.staff_id == access.staff_id,
        AttendanceRecord.work_date == today, AttendanceRecord.clock_out.is_(None)
    ).order_by(AttendanceRecord.clock_in.desc()))).scalars().first()
    if current:
        raise HTTPException(status_code=409, detail="You are already clocked in")
    row = AttendanceRecord(tenant_id=access.tenant_id, staff_id=access.staff_id, work_date=today,
                           clock_in=datetime.now(timezone.utc).replace(tzinfo=None), status="present")
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return _item(row)

@router.post("/punch-out")
async def punch_out(access: Access = Depends(require("staff.view", feature="staff")), db: AsyncSession = Depends(get_tenant_db)):
    if not access.staff_id:
        raise HTTPException(status_code=403, detail="This account is not linked to a staff profile")
    row = (await db.execute(select(AttendanceRecord).where(
        AttendanceRecord.tenant_id == access.tenant_id, AttendanceRecord.staff_id == access.staff_id,
        AttendanceRecord.clock_out.is_(None)
    ).order_by(AttendanceRecord.clock_in.desc()))).scalars().first()
    if not row:
        raise HTTPException(status_code=409, detail="No active clock-in found")
    row.clock_out = datetime.now(timezone.utc).replace(tzinfo=None)
    await db.commit()
    await db.refresh(row)
    return _item(row)

@router.get("")
async def attendance_history(
    staff_id: uuid.UUID | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    access: Access = Depends(require("staff.view", feature="staff")),
    db: AsyncSession = Depends(get_tenant_db),
):
    query = select(AttendanceRecord).where(AttendanceRecord.tenant_id == access.tenant_id)
    if not access.is_owner:
        if not access.staff_id:
            raise HTTPException(status_code=403, detail="Staff profile required")
        query = query.where(AttendanceRecord.staff_id == access.staff_id)
    elif staff_id:
        query = query.where(AttendanceRecord.staff_id == staff_id)
    if date_from:
        query = query.where(AttendanceRecord.work_date >= date_from)
    if date_to:
        query = query.where(AttendanceRecord.work_date <= date_to)
    rows = (await db.execute(query.order_by(AttendanceRecord.work_date.desc(), AttendanceRecord.clock_in.desc())
                              .limit(limit).offset(offset))).scalars().all()
    return [_item(row) for row in rows]
