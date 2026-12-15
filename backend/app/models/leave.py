"""Tenant-scoped staff leave requests."""
from sqlalchemy import Column, Date, DateTime, ForeignKey, Index, String, Text
from sqlalchemy.dialects.postgresql import UUID
from app.models.base import Base, TENANT_RLS, TenantScoped, created_at_column, updated_at_column, uuid_pk

class LeaveRequest(TenantScoped, Base):
    __tablename__ = "leave_requests"
    __table_args__ = (Index("ix_leave_tenant_staff_dates", "tenant_id", "staff_id", "start_date", "end_date"), TENANT_RLS)
    id = uuid_pk()
    staff_id = Column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=False)
    start_date = Column(Date, nullable=False)
    end_date = Column(Date, nullable=False)
    leave_type = Column(String(30), nullable=False, default="annual", server_default="annual")
    reason = Column(Text, nullable=True)
    status = Column(String(20), nullable=False, default="pending", server_default="pending")
    reviewer_staff_id = Column(UUID(as_uuid=True), nullable=True)
    review_note = Column(Text, nullable=True)
    reviewed_at = Column(DateTime, nullable=True)
    created_at = created_at_column()
    updated_at = updated_at_column()
