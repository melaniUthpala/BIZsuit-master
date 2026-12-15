"""Owner-managed payroll statements; staff can view only their own entries."""
import uuid
from datetime import date, datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.core.tenant import get_tenant_db
from app.models import PayrollEntry
from app.services.access import Access, require

router = APIRouter(prefix="/payroll", tags=["Payroll"])

class PayrollCreate(BaseModel):
    staff_id: uuid.UUID
    period_start: date
    period_end: date
    base_salary: Decimal = Field(ge=0, max_digits=12, decimal_places=2)
    overtime_hours: Decimal = Field(default=Decimal("0"), ge=0, max_digits=8, decimal_places=2)
    overtime_rate: Decimal = Field(default=Decimal("0"), ge=0, max_digits=12, decimal_places=2)
    bonus: Decimal = Field(default=Decimal("0"), ge=0, max_digits=12, decimal_places=2)
    deductions: Decimal = Field(default=Decimal("0"), ge=0, max_digits=12, decimal_places=2)
    currency: str = Field(default="LKR", min_length=3, max_length=8)
    note: str | None = Field(default=None, max_length=1000)

    @model_validator(mode="after")
    def valid_period(self):
        if self.period_end < self.period_start:
            raise ValueError("period_end must be on or after period_start")
        return self

class PayrollStatus(BaseModel):
    status: str

def _money(v):
    return str(Decimal(v).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))

def _item(r):
    ot = r.overtime_hours * r.overtime_rate
    net = r.base_salary + ot + r.bonus - r.deductions
    return {"id": str(r.id), "staff_id": str(r.staff_id), "period_start": r.period_start.isoformat(),
            "period_end": r.period_end.isoformat(), "base_salary": _money(r.base_salary),
            "overtime_hours": _money(r.overtime_hours), "overtime_rate": _money(r.overtime_rate),
            "overtime_pay": _money(ot), "bonus": _money(r.bonus), "deductions": _money(r.deductions),
            "net_pay": _money(net), "currency": r.currency, "note": r.note, "status": r.status,
            "paid_at": r.paid_at.isoformat() + "Z" if r.paid_at else None}

@router.get("")
async def list_payroll(staff_id: uuid.UUID | None = None, period_start: date | None = None,
                      access: Access = Depends(require("staff.view", feature="staff")),
                      db: AsyncSession = Depends(get_tenant_db)):
    q = select(PayrollEntry).where(PayrollEntry.tenant_id == access.tenant_id)
    if not access.is_owner:
        if not access.staff_id: raise HTTPException(403, "Staff profile required")
        q = q.where(PayrollEntry.staff_id == access.staff_id)
    elif staff_id:
        q = q.where(PayrollEntry.staff_id == staff_id)
    if period_start: q = q.where(PayrollEntry.period_start == period_start)
    rows = (await db.execute(q.order_by(PayrollEntry.period_start.desc()).limit(300))).scalars().all()
    return [_item(r) for r in rows]

@router.post("")
async def create_payroll(data: PayrollCreate, access: Access = Depends(require("staff.manage", feature="staff")),
                         db: AsyncSession = Depends(get_tenant_db)):
    if not access.is_owner: raise HTTPException(403, "Only the business owner can create payroll entries")
    row = PayrollEntry(tenant_id=access.tenant_id, **data.model_dump(), status="draft")
    db.add(row)
    try:
        await db.commit()
    except Exception:
        await db.rollback()
        raise HTTPException(409, "A payroll entry already exists for this staff member and period")
    await db.refresh(row)
    return _item(row)

@router.patch("/{entry_id}")
async def update_payroll_status(entry_id: uuid.UUID, data: PayrollStatus,
                                access: Access = Depends(require("staff.manage", feature="staff")),
                                db: AsyncSession = Depends(get_tenant_db)):
    if not access.is_owner: raise HTTPException(403, "Only the business owner can update payroll status")
    if data.status not in {"draft", "approved", "paid"}: raise HTTPException(422, "Status must be draft, approved or paid")
    row = (await db.execute(select(PayrollEntry).where(PayrollEntry.tenant_id == access.tenant_id,
                                                       PayrollEntry.id == entry_id))).scalars().first()
    if not row: raise HTTPException(404, "Payroll entry not found")
    row.status = data.status
    row.paid_at = datetime.now(timezone.utc).replace(tzinfo=None) if data.status == "paid" else None
    await db.commit()
    await db.refresh(row)
    return _item(row)
