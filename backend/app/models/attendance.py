"""Tenant-scoped staff attendance records."""
import uuid
from sqlalchemy import Column, Date, DateTime, ForeignKey, Index, String, Text
from sqlalchemy.dialects.postgresql import UUID
from app.models.base import Base, TENANT_RLS, TenantScoped, created_at_column, updated_at_column, uuid_pk

class AttendanceRecord(TenantScoped, Base):
    __tablename__ = "attendance_records"
    __table_args__ = (Index("ix_attendance_tenant_staff_date", "tenant_id", "staff_id", "work_date"), TENANT_RLS)
    id = uuid_pk()
    staff_id = Column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=False)
    work_date = Column(Date, nullable=False)
    clock_in = Column(DateTime, nullable=False)
    clock_out = Column(DateTime, nullable=True)
    status = Column(String(20), nullable=False, default="present", server_default="present")
    note = Column(Text, nullable=True)
    created_at = created_at_column()
    updated_at = updated_at_column()
