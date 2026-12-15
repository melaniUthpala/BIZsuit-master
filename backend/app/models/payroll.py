"""Tenant-scoped payroll statements with configurable overtime and bonus amounts."""
from sqlalchemy import Column, Date, DateTime, ForeignKey, Index, Numeric, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import UUID
from app.models.base import Base, TENANT_RLS, TenantScoped, created_at_column, updated_at_column, uuid_pk

class PayrollEntry(TenantScoped, Base):
    __tablename__ = "payroll_entries"
    __table_args__ = (
        UniqueConstraint("tenant_id", "staff_id", "period_start", "period_end", name="uq_payroll_staff_period"),
        Index("ix_payroll_tenant_period", "tenant_id", "period_start", "period_end"),
        TENANT_RLS,
    )
    id = uuid_pk()
    staff_id = Column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=False)
    period_start = Column(Date, nullable=False)
    period_end = Column(Date, nullable=False)
    base_salary = Column(Numeric(12, 2), nullable=False)
    overtime_hours = Column(Numeric(8, 2), nullable=False, default=0, server_default="0")
    overtime_rate = Column(Numeric(12, 2), nullable=False, default=0, server_default="0")
    bonus = Column(Numeric(12, 2), nullable=False, default=0, server_default="0")
    deductions = Column(Numeric(12, 2), nullable=False, default=0, server_default="0")
    currency = Column(String(8), nullable=False, default="LKR", server_default="LKR")
    note = Column(Text, nullable=True)
    status = Column(String(20), nullable=False, default="draft", server_default="draft")
    paid_at = Column(DateTime, nullable=True)
    created_at = created_at_column()
    updated_at = updated_at_column()
